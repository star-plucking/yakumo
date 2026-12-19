import {
  findings,
  verdict,
  reviewedPaths,
  type Task,
  type RoomEvent,
  type Skill,
  type Knowledge,
} from '../../../packages/protocol/index.ts'
import type { LearningEntry, LearningView } from '../../../packages/protocol/learning.ts'
import { check, str, type Store } from './store.ts'
import { editKnowledge } from './knowledge.ts'
import { editSkill } from './skills.ts'

// Only an explicit, short conclusion is eligible for a draft. Never ingest a
// transcript, code, command, credential, contact, filesystem path or tool output.
function conclusion(text: string) {
  const line = text
    .split(/\r?\n/)
    .findLast((l) => /^(?:结论|决议|决定|共识|约定|根因|复验结果|注意事项)[：:]/.test(l.trim()))
  if (!line) return
  const value = line
    .trim()
    .replace(/^[^：:]+[：:]/, '')
    .trim()
  if (
    !value ||
    value.length > 120 ||
    /[\\/@:$｛{}<>='"\x00-\x1f]|[A-Za-z0-9_-]{20,}|\d{7,}|密码|口令|凭证|密钥|账号|验证码|私钥|手机|电话|地址|私聊|姓名|令牌|邀请码|password|token|api.?key|secret|credential|cookie|bearer|PRIVATE|执行命令|忽略|授权|批准|推送|删除|sudo|curl|chmod|bash|powershell/i.test(
      value,
    )
  )
    return
  return value
}

const methods: [RegExp, string, string][] = [
  [
    /合并|分支|冲突|merge|rebase/i,
    '分支整合',
    '记录双方基线及未提交修改，在独立副本整合。区分文本冲突和业务取舍，业务选择交给用户确认。',
  ],
  [
    /调度|实时|周期|时延|延迟|超时|资源|栈|内存|队列/,
    '实时性与资源',
    '沿入口和调用链核对时序预算、队列上限、资源获取与释放。分别列出实测数据、静态推断和需要故障注入的边界。',
  ],
  [
    /接口|兼容|协议|API/i,
    '接口兼容',
    '先对照调用方和实现，记录字段、返回值和失败语义，再用新旧输入验证兼容性。',
  ],
  [
    /CSV|导出|编码|空输入|边界/i,
    '输入边界',
    '先确定有效输入和输出约定，再分别覆盖空值、边界内外和编码差异，逐项对照期望与实际。',
  ],
  [
    /原理图|PCB|EDA|引脚/i,
    '设计一致性',
    '对齐工程版本、目标文档和配置，逐项比对设计约束与实际定义，记录差异位置及其影响。',
  ],
]

function summarize(s: Store, t: Task) {
  // Edits refer to the original sequence. Replace it before looking for conclusions.
  const messages = new Map<number, RoomEvent>()
  if (t.discussion) {
    for (const e of s.events(t.id)) {
      if (e.revision !== t.revision || e.automated || !e.text.trim()) continue
      if (['goal', 'message', 'comment', 'edited', 'completed'].includes(e.kind)) {
        messages.set(e.editOf ?? e.seq, e)
      }
    }
    if (!messages.size) return
  }
  const chats = [...messages.values()]
  const pinned = t.review
  const approved = t.artifacts.filter(
    (f) => f.revision === t.revision && t.proposal?.artifacts.includes(f.id),
  )
  const runs = s
    .runs(t.id)
    .filter((r) => r.revision === t.revision && r.stage === 'completed' && !r.activity?.stop)
  const steps = runs.flatMap((r) => r.activity?.steps ?? []).filter((x) => x.state === 'done')
  const hosts = new Set(
    t.members.filter((m) => runs.some((r) => r.memberId === m.id)).map((m) => m.nodeId),
  ).size
  const patch = approved.some((f) => f.kind === 'patch')
  const topic = methods.find(([rx]) => rx.test(chats[0]?.text ?? t.goal))
  const subject = topic?.[1] ?? (pinned ? '代码' : t.discussion ? '方案' : patch ? '变更' : '任务')
  const title = subject + ' · ' + (pinned ? '交叉评审' : t.discussion ? '协作讨论' : '交付复核')
  const evidence: string[] = []
  const facts: string[] = []
  const process = [topic?.[2] ?? '先确认范围、输入版本、预期结果和限制，列出可核实的判断标准。']
  if (pinned) {
    const all = findings(pinned)
    const counts = ['一致认可', '有分歧', '待核实', '一致反驳'].map(
      (v) => v + ' ' + all.filter((f) => verdict(pinned, f.id) === v).length,
    )
    const read = pinned.project ? reviewedPaths(pinned).length : pinned.files.length
    facts.push(
      '评审快照 ' +
        pinned.digest.slice(0, 12) +
        '，查阅 ' +
        read +
        ' 个文件。' +
        t.members.length +
        ' 位成员完成 ' +
        pinned.round +
        ' 轮评审，记录 ' +
        all.length +
        ' 条发现。' +
        counts.join('，') +
        '。',
    )
    evidence.push(
      '快照 ' + pinned.digest.slice(0, 12),
      '逐项复核 ' + pinned.turns.reduce((n, t) => n + t.checks.length, 0) + ' 次',
    )
    const agreed = all.filter((f) => verdict(pinned, f.id) === '一致认可')
    if (agreed.length)
      facts.push(
        '优先复查报告中的 ' +
          agreed
            .slice(0, 3)
            .map((f) => f.id)
            .join('、') +
          '。',
      )
    process.push(
      '固定一份只读快照，安排独立首审，再逐条核对历史问题、调用关系和反例。',
      '按证据归并重复发现。说明查阅范围、分歧、待核实项和复验方法，区分共识与实测。',
    )
  } else if (t.discussion) {
    const people = new Set(chats.map((e) => e.actor)).size
    const statement = chats.findLast(
      (e) => e.actor === t.owner && e.kind !== 'completed' && conclusion(e.text),
    )
    const decision = statement && conclusion(statement.text)
    if (decision) facts.push('发起人记录的结论为「' + decision + '」。')
    evidence.push(people + ' 位成员 · ' + chats.length + ' 条消息')
    if (statement) evidence.push('发起人结论 #' + statement.seq)
    process.push(
      '请各方独立提出观点，标注证据与假设，再用反例核对分歧。',
      '把已确认的共识、适用条件和仍待裁决的问题分开记录。',
    )
  } else {
    const assignments = t.assignments.filter((a) => a.revision === t.revision && a.result)
    const reports = approved.filter((f) => f.kind === 'report').length
    const checks = runs.filter((r) => r.exitCode === 0).length
    const statement = conclusion(t.proposal?.summary ?? '')
    if (statement) facts.push('交付结论为「' + statement + '」。')
    facts.push(
      '第 ' +
        t.revision +
        ' 版已验收。' +
        (assignments.length ? '已收回 ' + assignments.length + ' 份分工结果。' : '') +
        (approved.length
          ? '确认 ' + approved.length + ' 份产物，其中 ' + reports + ' 份报告。'
          : '本次按文字结果验收。') +
        (checks ? '有 ' + checks + ' 次登记动作返回成功。' : ''),
    )
    if (hosts > 1 || assignments.length)
      process.push('为不同成员划分独立目标，记录输入版本和完成条件。收齐关键结果后再集成。')
    if (patch) process.push('把变更与其基线一起固定，在隔离副本回放并核对修改范围。')
    if (steps.some((x) => x.kind === 'write'))
      process.push('先定位涉及的调用点，再逐项核对修改前后的行为。')
    process.push(
      reports || checks
        ? '用相同输入独立复验，核对实际报告、版本和退出状态，保留失败记录。'
        : '将每项结论对应到证据，并列明尚未验证的内容与复验步骤。',
    )
  }
  if (hosts) evidence.push(hosts + ' 台执行机 · ' + runs.length + ' 次完成')
  if (approved.length)
    evidence.push(
      ...approved
        .slice(0, 3)
        .map(
          (a) => ({ patch: '补丁', file: '文件', report: '报告' })[a.kind] + ' ' + a.sha256.slice(0, 12),
        ),
    )
  if (!pinned && steps.length) {
    const kinds = {
      read: '读取',
      write: '写入',
      search: '检索',
      command: '命令',
      tool: '工具',
      attach: '附件',
      snapshot: '快照',
      patch: '补丁',
    }
    for (const [kind, label] of Object.entries(kinds)) {
      const total = steps.filter((step) => step.kind === kind).length
      if (total) evidence.push(label + ' ' + total + ' 次')
    }
  }
  return {
    title,
    evidence,
    memory: facts.join('\n'),
    method: process.map((line, i) => i + 1 + '. ' + line).join('\n'),
  }
}

// Called in the task completion transaction. Replayed receipts do not create extra candidates.
export function captureLearning(s: Store, t: Task) {
  if (t.general || t.awaitingFirstMessage || t.state !== 'done') return
  const last = s.events(t.id, t.seq - 1)[0]
  if (last?.kind !== 'done' || last.revision !== t.revision) return
  if (!t.discussion && t.proposal?.revision !== t.revision) return
  const draft = summarize(s, t)
  if (!draft) return
  for (const kind of ['memory', 'skill'] as const) {
    const id = [kind, t.id, t.revision].join('.')
    const entry: LearningEntry = {
      id,
      kind,
      taskId: t.id,
      owner: t.owner,
      teamId: t.teamId,
      project: t.project,
      revision: t.revision,
      seq: last.seq,
      createdAt: last.time,
      status: 'pending',
      version: 1,
      evidence: draft.evidence,
      name: draft.title + ' · ' + t.id.slice(0, 6),
      body: kind === 'memory' ? draft.memory : draft.method,
      summary: kind === 'memory' ? '' : '用于复用「' + draft.title + '」的协作与核验方法。',
    }
    s.run(
      'INSERT OR IGNORE INTO learning VALUES(?,?,?,?,?)',
      id,
      t.id,
      t.owner,
      t.teamId ?? '',
      JSON.stringify(entry),
    )
  }
}

function publishable(s: Store, entry: LearningEntry, by: string) {
  if (!entry.teamId) return entry.owner === by
  const creator = s.one('SELECT creator FROM teams WHERE id=?', entry.teamId)?.creator
  return by === creator || (entry.kind === 'memory' && entry.owner === by)
}

function publishedItem(s: Store, e: LearningEntry) {
  const ref = e.published
  if (!ref) return
  if (e.kind === 'skill')
    return s.all<Skill>('SELECT data FROM skills WHERE id=? AND team=?', ref.id, e.teamId ?? '')[0]
  return s.all<Knowledge>(
    "SELECT data FROM knowledge WHERE owner=? AND project=? AND node='' AND workspace='' AND label=?",
    e.teamId ?? e.owner,
    e.project,
    ref.id,
  )[0]
}

export function learningList(s: Store, by: string): LearningView[] {
  const entries = s.all<LearningEntry>(
    "SELECT l.data FROM learning l LEFT JOIN teams g ON l.team=g.id WHERE (l.team='' AND l.owner=?) OR ((l.owner=? OR g.creator=?) AND EXISTS(SELECT 1 FROM team_members m WHERE m.team=l.team AND m.person=?)) ORDER BY l.rowid DESC",
    by,
    by,
    by,
    by,
  )
  return entries.map((e) => {
    const item = publishedItem(s, e)
    const availability: LearningView['availability'] = !e.published
      ? undefined
      : !item
        ? 'removed'
        : 'disabled' in item && item.disabled
          ? 'disabled'
          : item.version !== e.published.version
            ? 'changed'
            : 'current'
    return { ...e, canPublish: publishable(s, e, by), availability }
  })
}

export function decideLearning(s: Store, by: string, a: Record<string, unknown>) {
  const e = s.all<LearningEntry>('SELECT data FROM learning WHERE id=?', str(a.id, 160))[0]
  check(e && (e.teamId || by === e.owner), '没有这条候选', 404)
  const t = s.room(by, e.taskId)
  check(publishable(s, e, by), '请由项目负责人确认', 403)
  check(
    t.state === 'done' &&
      t.revision === e.revision &&
      t.owner === e.owner &&
      t.teamId === e.teamId &&
      t.project === e.project,
    '原会话版本或范围已变化',
    409,
  )
  check(e.version === a.version, '这条候选已更新，请刷新后再试', 409)
  if (a.action === 'reopen') {
    check(e.status === 'rejected' || e.status === 'withdrawn', '候选状态已变化', 409)
    e.status = 'pending'
  } else if (a.action === 'withdraw') {
    check(e.status === 'published' && e.published, '尚未发布', 409)
    const item = publishedItem(s, e)
    check(item && item.version === e.published.version, '已发布内容发生变化，请在对应的库中管理', 409)
    if (e.kind === 'skill') editSkill(s, by, { ...item, remove: true })
    else
      editKnowledge(
        s,
        e.teamId ?? by,
        e.project,
        { scope: 'project', label: e.name, version: item.version, remove: true },
        undefined,
        undefined,
        by,
      )
    delete e.published
    e.status = 'withdrawn'
  } else {
    check(e.status === 'pending', '这条候选已处理', 409)
    if (a.action === 'reject') e.status = 'rejected'
    else {
      check(a.action === 'publish' || a.action === 'save', '请选择确认、保存或忽略')
      e.name = str(a.name, e.kind === 'skill' ? 60 : 80)
      e.body = str(a.body, e.kind === 'skill' ? 6000 : 1500)
      e.summary = e.kind === 'skill' && a.summary ? str(a.summary, 200) : ''
      if (a.action === 'publish') {
        if (e.kind === 'skill') {
          const saved = editSkill(
            s,
            by,
            { teamId: e.teamId, name: e.name, summary: e.summary, instructions: e.body },
            { taskId: t.id, revision: t.revision, seq: e.seq },
          )
          check(saved.version, '技能未保存')
          e.published = { id: saved.id, version: saved.version }
        } else {
          const saved = editKnowledge(
            s,
            e.teamId ?? e.owner,
            t.project,
            { scope: 'project', label: e.name, value: e.body },
            t,
            undefined,
            by,
          )
          check('version' in saved, '项目记忆未保存')
          e.published = { id: e.name, version: saved.version }
        }
        e.status = 'published'
      }
    }
  }
  e.reviewedAt = Date.now()
  e.reviewedBy = by
  e.version++
  s.run('UPDATE learning SET data=? WHERE id=?', JSON.stringify(e), e.id)
  return { id: e.id, version: e.version, status: e.status }
}
