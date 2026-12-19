import { rememberAgent } from './contacts.ts'
import { startExperiment, evolutionStatus } from './evolution.ts'
import { answer, clarify, describeGoal, question, settings } from './core.ts'
import type { Plan } from '../../../packages/protocol/plans.ts'
import type { Question } from '../../../packages/coordination-core/types.ts'
import { randomUUID as uid } from 'node:crypto'
import { check, str, strings, type Store } from './store.ts'
import {
  terminal,
  approvedTurn,
  type RoomEvent,
  type Task,
  type Command,
  type ProjectSnapshot,
  type Member,
  type AgentGrant,
  type Run,
  type Receipt,
  type Artifact,
  type Device,
} from '../../../packages/protocol/index.ts'

import { manager, memory, overview, recall, summary } from './general.ts'
import { knowledge, editKnowledge, contextFor, memberNotes } from './knowledge.ts'
import { identityId, bots, profile, forkSpec, newIdentity } from './bots.ts'
import { reviewer, reviewPrompt } from './reviewer.ts'
import { planner } from './plans.ts'
import { captureLearning } from './learning.ts'
import { pickSkills, activeSkills } from './skills.ts'
import { groupChat } from './group-chat.ts'
import { messageAttachments } from './message-files.ts'
import { startActivity, recordActivity } from './activity.ts'
import { replyTo, quotedPrompt, editMessage, regenerate } from './message-actions.ts'
import { memberTitle, type ChatTurn } from './chat-permissions.ts'
import { nativeSelection } from './native-skills.ts'
import { attached, detach } from './invites.ts'
import { myTeams, teamTargets, teamPermission } from './teams.ts'
type Args = Record<string, unknown>
export function rooms(s: Store, online: (id: string) => boolean) {
  const devices = (owner: string) =>
    s.devices(owner).map((d) => ({ ...d, online: online(d.id) && d.enabled }))
  function targets(owner: string, project?: string) {
    const roles = bots(s, owner)
    const base = devices(owner)
      .filter((d) => d.online && !d.paused)
      .flatMap((d) =>
        d.workspaces
          .filter((w) => !w.missing && (!project || w.project === project))
          .flatMap((w) =>
            d.runtimes
              .filter((r) => !r.blocked)
              .map((r) => ({
                project: w.project,
                nodeId: d.id,
                nodeName: d.name,
                workspaceId: w.id,
                workspace: w.alias,
                base: w.base,
                agent: r.kind,
                delivery: r.delivery,
                multiAgent: d.multiAgent,
                identities: d.identities,
                canFork: r.kind === 'codex' && !!d.multiAgent,
              })),
          ),
      )
    return base.flatMap((x) => [
      {
        ...x,
        identityId: identityId(owner, x.nodeId, x.workspaceId, x.agent),
        botId: undefined,
        botName: undefined,
      },
      ...((x.agent === 'codex' || x.identities) && x.multiAgent
        ? roles
            .filter(
              (b) => b.agent === x.agent && b.nodeId === x.nodeId && b.workspaceId === x.workspaceId,
            )
            .map((b) => ({ ...x, identityId: b.id, botId: b.id, botName: b.name }))
        : []),
    ])
  }
  function addMember(t: Task, a: Args, role: Member['role'], by = t.owner) {
    const m = resolveMember(t, a, role)
    rememberAgent(s, by, t, m)
    return m
  }
  function resolveMember(t: Task, a: Args, role: Member['role']) {
    const fork = a.fork === undefined ? undefined : forkSpec(a.fork)
    if (fork)
      check(role === 'peer' && t.discussion && a.agent === 'codex', '只有讨论可以直接添加临时角色', 403)
    if (t.teamId) {
      check(s.inTeam(t.owner, t.teamId), '发起人已离开团队', 403)
      const x = teamTargets(s, t.teamId, online).find(
        (x) =>
          x.shareId === a.shareId &&
          x.project === t.project &&
          x.nodeId === a.nodeId &&
          x.workspaceId === a.workspaceId &&
          x.agent === a.agent,
      )
      check(
        x && !x.blocked && (role === 'peer' || x.mode === 'work'),
        '团队成员未共享此目标、已离线或仅允许交流',
        403,
      )
      if (a.botId !== undefined) check(a.botId === x.botId, '所选角色与共享不一致', 403)
      if (fork) check(x.multiAgent && (x.allowForks || x.owner === t.owner), '对方没有开放临时分身', 403)
      const current = t.members.find((m) => !m.binding && !m.bot?.temporary && m.shareId === x.shareId)
      if (current && !fork) return current
      const m: Member = {
        id: uid(),
        role,
        shareId: x.shareId,
        bot: fork
          ? newIdentity(t, fork, x.botId)
          : profile(s, x.owner, x.nodeId, x.workspaceId, x.botId),
        sponsor: x.owner,
        offered: role === 'peer',
        nodeId: x.nodeId,
        nodeName: x.nodeName,
        workspaceId: x.workspaceId,
        agent: x.agent,
        delivery: x.delivery,
      }
      t.members.push(m)
      chat.permissions.inherit(t, m)
      return m
    }
    check(!a.shareId, '团队共享只能用于团队房间', 403)
    const match = targets(t.owner, t.project).find(
      (x) =>
        x.nodeId === a.nodeId &&
        x.agent === a.agent &&
        x.workspaceId === a.workspaceId &&
        x.botId === a.botId,
    )
    check(match, '设备未授权、离线或工作区不匹配', 403)
    if (fork) check(match.multiAgent, '请先升级到支持分身的助手', 409)
    let m = t.members.find(
      (m) =>
        !fork &&
        m.bot?.id === match.botId &&
        !m.binding &&
        m.nodeId === match.nodeId &&
        m.agent === match.agent &&
        m.workspaceId === match.workspaceId,
    )
    if (!m) {
      m = {
        id: uid(),
        role,
        bot: fork
          ? newIdentity(t, fork, match.botId)
          : profile(s, t.owner, match.nodeId, match.workspaceId, match.botId),
        nodeId: match.nodeId,
        nodeName: match.nodeName,
        workspaceId: match.workspaceId,
        agent: match.agent,
        delivery: match.delivery,
      }
      t.members.push(m)
      chat.permissions.inherit(t, m)
    }
    return m
  }
  function member(t: Task, id: unknown) {
    const m = t.members.find((m) => m.id === id)
    check(m, '找不到成员')
    return m
  }
  function files(t: Task, ids: string[]) {
    return ids.map((id) => {
      const file = t.artifacts.find((f) => f.id === id)
      check(file, '找不到文件', 404)
      return file
    })
  }
  function schedule(
    t: Task,
    m: Member,
    prompt: string,
    depth: number,
    assignmentId?: string,
    inputs: Artifact[] = [],
    steer = false,
    stop = false,
    turn?: ChatTurn,
  ) {
    if (!stop && t.spec?.pending && m.role === 'lead') {
      s.event(t, 'waiting', 'system', '已有新进展，等目标澄清后交给主控')
      return
    }
    if (depth > 6) {
      t.state = 'waiting'
      s.event(t, 'limit', 'system', '连续唤醒已达 6 次，等待用户继续')
      return
    }
    check(m.binding !== 'retired', '该成员已退出', 409)
    if (m.binding === 'joined') return
    const sponsor = m.sponsor ?? t.owner
    check(stop || s.canRead(sponsor, t), '设备分享者已离开', 403)
    const device = devices(sponsor).find((d) => d.id === m.nodeId)
    if (m.grant && !stop)
      check(
        m.grant.principal === t.owner && m.grant.taskId === t.id && device?.version === m.grant.version,
        '当前任务授权已失效',
        403,
      )
    check(device && (stop || device.online), '设备离线或已撤销', 409)
    const share = t.teamId && !stop ? teamPermission(s, t, m, device) : undefined
    if (t.teamId && !stop) check(!device.paused && share, '团队授权已撤回或暂停', 403)
    if (t.review && !stop)
      check(
        device.reviewCapable && (!t.review.project || device.projectReview) && !device.paused,
        '该主机需要更新助手或恢复接单',
        409,
      )
    if (m.bot && !stop)
      check(
        device.multiAgent && (m.agent === 'codex' || device.identities),
        '请升级助手后再使用固定角色或分身',
        409,
      )
    const execution = turn?.execution
    if (execution)
      check(
        device.chatPermissions && !device.paused && (!t.teamId || (!!share && share.mode === 'work')),
        '该智能体未授权执行',
        403,
      )
    const selected = stop ? undefined : (turn?.nativeSkills ?? m.nativeSkills)
    const nativeSkills = nativeSelection(
      device,
      m.workspaceId,
      selected?.map((s) => s.id),
    )
    const attachments = turn?.attachments?.length ? files(t, turn.attachments) : undefined
    if (attachments) check(device.chatFiles, '该执行机需要更新助手后才能接收聊天附件', 409)
    if (turn?.observe) check(device.chatFiles, '多人讨论前请更新执行机助手', 409)
    const cmd: Command = {
      observe: turn?.observe,
      attachments,
      execution,
      nativeSkills,
      skills: stop ? undefined : activeSkills(s, t.skills),
      review:
        !stop && t.review ? { round: t.review.round, patch: t.review.phase === 'patch' } : undefined,
      bot: m.bot,
      team: share ? { id: share.teamId, shareId: share.id, project: share.project } : undefined,
      grant: m.grant,
      placement: m.placement ?? 'auto',
      base: device.workspaces.find((w) => w.id === m.workspaceId)?.base,
      general: t.general,
      sourceSeq: turn?.seq ?? t.seq,
      action: m.action,
      type: stop ? 'run.stop' : 'run.start',
      commandId: uid(),
      runId: uid(),
      taskId: t.id,
      memberId: m.id,
      principalId: t.teamId && !stop ? t.owner : (m.grant?.principal ?? sponsor),
      nodeId: m.nodeId,
      workspaceId: m.workspaceId,
      project: t.teamId
        ? (device.workspaces.find((w) => w.id === m.workspaceId)?.project ?? t.project)
        : (m.localProject ?? t.project),
      agent: m.agent,
      policyVersion: device.version,
      revision: t.revision,
      prompt,
      inputs,
      depth,
      assignmentId,
      steer: steer && !execution && !attachments && !turn?.observe && m.role !== 'peer',
      role: m.role,
    }
    check(approvedTurn(t, m, cmd), '执行授权已失效', 403)
    const job: Run = {
      observe: cmd.observe,
      activity: startActivity(cmd),
      sourceSeq: cmd.sourceSeq,
      execution,
      nativeSkills,
      id: cmd.runId,
      stage: 'queued',
      revision: t.revision,
      memberId: m.id,
      assignmentId,
    }
    s.run(
      'INSERT INTO commands VALUES(?,?,?,?,?)',
      cmd.commandId,
      m.nodeId,
      t.id,
      JSON.stringify(cmd),
      JSON.stringify(job),
    )
    s.event(t, 'queued', m.id, stop ? '等待设备确认停止' : '已排队', { runId: job.id })
    if (execution)
      s.event(
        t,
        'permission',
        'system',
        execution.by +
          ' · ' +
          (execution.scope === 'once' ? '仅本次执行' : '本群授权执行') +
          ' · ' +
          (m.bot?.name ?? m.agent) +
          ' · ' +
          m.nodeName,
        { runId: job.id, target: m.id, execution, sourceSeq: cmd.sourceSeq },
      )
    if (stop && device.revokedAt) {
      job.stage = 'stopped'
      s.run('UPDATE commands SET run=? WHERE id=?', JSON.stringify(job), cmd.commandId)
      s.event(t, 'stopped', m.id, '设备已确认撤销', { runId: job.id })
    }
    return job.id
  }
  function listActions(owner: string, project?: string) {
    return devices(owner)
      .filter((d) => d.online && !d.paused)
      .flatMap((d) =>
        (d.actions ?? []).flatMap((a) => {
          const w = d.workspaces.find((w) => w.id === a.workspaceId)
          return w && !w.missing && (!project || w.project === project)
            ? [{ ...a, project: w.project, nodeId: d.id, nodeName: d.name, workspace: w.alias }]
            : []
        }),
      )
  }
  function actionMember(t: Task, a: Args, role: Member['role']) {
    check(!t.teamId, '团队共享不包含个人登记动作', 403)
    const item = listActions(t.owner, t.project).find(
      (x) =>
        x.nodeId === a.nodeId &&
        x.workspaceId === a.workspaceId &&
        x.id === a.actionId &&
        x.version === a.version,
    )
    check(item, '动作未登记或版本不符', 409)
    const m: Member = {
      id: uid(),
      role,
      nodeId: item.nodeId,
      nodeName: item.nodeName,
      workspaceId: item.workspaceId,
      agent: 'action',
      delivery: 'action',
      action: { id: item.id, version: item.version, workspaceId: item.workspaceId },
    }
    t.members.push(m)
    return m
  }
  function runAction(t: Task, a: Args, depth: number) {
    const inputs = files(t, strings(a.inputs ?? []))
    check(
      inputs.every((f) => f.revision === t.revision) &&
        inputs.filter((f) => f.kind === 'patch').length <= 1,
      '动作输入无效',
      409,
    )
    const target = actionMember(t, a, 'worker')
    s.event(t, 'action', target.id, '执行登记动作 ' + target.action!.id)
    return { runId: schedule(t, target, '', depth, undefined, inputs) }
  }
  const reviews = reviewer(s, (t, m) => schedule(t, m, '代码交叉评审', 0)!)
  function create(
    owner: string,
    a: Args,
    parent?: string,
    snapshot?: ProjectSnapshot,
    approvedInputs: Artifact[] = [],
    plan?: Plan,
  ) {
    const blank =
      !parent && !a.review && (a.goal === undefined || (typeof a.goal === 'string' && !a.goal.trim()))
    const t: Task = {
      id: uid(),
      owner,
      parent,
      core: plan?.core ?? settings(s, owner).active,
      planId: plan?.autonomous ? plan.id : undefined,
      goal: blank ? (a.discussion ? '新群聊' : '新任务') : str(a.goal),
      createdAt: Date.now(),
      awaitingFirstMessage: blank || undefined,
      project: str(a.project, 128),
      criteria: a.criteria ? str(a.criteria) : '',
      revision: 1,
      state: 'working',
      members: [],
      artifacts: [],
      assignments: [],
      seq: 0,
    }
    if (a.teamId !== undefined) {
      t.teamId = str(a.teamId, 64)
      check(s.inTeam(owner, t.teamId), '你不是团队成员', 403)
      t.project = s.projectName(t.teamId, t.project)
    }
    const inheritedFiles: string[] = []
    for (const f of approvedInputs) {
      const copy = {
        ...f,
        kind: 'file' as const,
        id: uid(),
        runId: '',
        memberId: owner,
        inputs: [],
        revision: t.revision,
      }
      t.artifacts.push(copy)
      inheritedFiles.push(copy.id)
    }
    if (a.origin !== undefined) {
      const origin = a.origin as Args
      check(!parent && origin && typeof origin === 'object', '无法引用这条消息')
      const source = s.room(owner, str(origin.taskId))
      const seq = replyTo(s, source, origin.seq)
      check(
        seq && t.teamId === source.teamId && (source.general || source.project === t.project),
        '来源消息不属于当前项目',
        403,
      )
      t.origin = { taskId: source.id, seq }
      if (origin.includeFiles === true) {
        check(!a.review && a.agent !== 'action', '只能向开发任务带入消息附件')
        const selected = s.events(source.id, seq - 1)[0]
        const original = selected.editOf ? s.events(source.id, selected.editOf - 1)[0] : selected
        for (const originalFile of files(source, original.attachments ?? [])) {
          const copy = {
            ...originalFile,
            id: uid(),
            revision: t.revision,
            runId: '',
            memberId: owner,
            inputs: [],
          }
          t.artifacts.push(copy)
          inheritedFiles.push(copy.id)
        }
      }
    }
    if (a.skills !== undefined) t.skills = pickSkills(s, owner, t.teamId, a.skills)
    check(!a.uploadIds || (!parent && !a.review && a.agent !== 'action'), '该操作不支持消息附件')
    const selectedFiles = [...inheritedFiles, ...(messageAttachments(s, t, a, owner) ?? [])]
    check(selectedFiles.length <= 8, '每条消息最多附带 8 个文件')
    const attached = selectedFiles.length ? selectedFiles : undefined
    check(!blank || !attached, '请随第一条消息一起发送附件')
    if (a.review) {
      check(
        !parent &&
          !a.discussion &&
          typeof a.review === 'object' &&
          Array.isArray(a.reviewers) &&
          a.reviewers.length >= 2,
        '请至少选择两位评审者',
      )
      for (const target of a.reviewers) {
        check(target && typeof target === 'object' && target.agent !== 'action', '请选择评审智能体')
        const m = addMember(t, target, 'worker')
        m.nativeSkills = chat.permissions.selections(t, m, owner, target.nativeSkillIds)
        const device = devices(m.sponsor ?? t.owner).find((d) => d.id === m.nodeId)
        check(
          device?.reviewCapable && (!snapshot || device.projectReview),
          '请先更新评审主机的助手',
          409,
        )
      }
      check(t.members.length === a.reviewers.length, '请选择不同的评审者')
      reviews.start(t, a.review as Args, snapshot)
      return { id: t.id }
    }
    if (a.discussion === true) {
      t.discussion = true
      check(
        Array.isArray(a.peers) &&
          (a.peers.length >= 2 ||
            (a.direct === true && a.peers.length === 1) ||
            (!parent && !!t.teamId && !a.peers.length)),
        '请选择对话成员，群聊至少两位',
      )
      for (const peer of a.peers) {
        check(peer && typeof peer === 'object', '成员信息无效')
        addMember(t, peer, 'peer')
      }
      check(t.members.length === a.peers.length, '请勿重复选择同一成员')
      if (a.moderated === true) {
        check(!parent && t.members.length >= 2, '请在新建群聊时开启大总管', 403)
        chat.configure(t, owner, { enabled: true, includeShared: a.includeShared === true })
        if (!blank) t.moderator!.pending.push(t.seq + 1)
      }
      if (blank) {
        const first = t.members[0]
        t.goal = t.members.length === 1 ? '新对话 · ' + memberTitle(first) : t.project + ' · 群聊'
        s.save(t)
        return { id: t.id }
      }
      const nativePicks: RoomEvent['nativePicks'] = {}
      const firstOnce = new Set<string>()
      for (const [i, peer] of t.members.entries()) {
        if (a.peers[i].executeOnce === true) {
          check(!parent && !t.moderator, '仅支持本人直接选择首条执行的 AI', 403)
          firstOnce.add(peer.id)
        }
        const selected = chat.permissions.selections(t, peer, owner, a.peers[i].nativeSkillIds)
        if (selected) nativePicks[peer.id] = selected
      }
      check(firstOnce.size <= 1, '首条只能指定一位执行成员')
      let executor: string | undefined
      if (a.executorIndex !== undefined) {
        check(
          !parent &&
            !t.moderator &&
            !a.discussionOnly &&
            Number.isSafeInteger(a.executorIndex) &&
            !!t.members[Number(a.executorIndex)],
          '请选择首条执行成员',
        )
        executor = t.members[Number(a.executorIndex)].id
      }
      const record = s.event(t, 'goal', owner, t.goal, {
        executor,
        attachments: attached,
        automated: !!parent,
        discussionOnly: a.discussionOnly === true,
        nativePicks: Object.keys(nativePicks).length ? nativePicks : undefined,
      })
      if (!t.moderator) chat.distribute(t, record, t.members, false, [...firstOnce])
      return { id: t.id }
    }
    const lead = a.agent === 'action' ? actionMember(t, a, 'lead') : addMember(t, a, 'lead')
    if (a.nativeSkillIds !== undefined)
      lead.nativeSkills = chat.permissions.selections(t, lead, owner, a.nativeSkillIds)
    if (a.placement) {
      check(['auto', 'worktree', 'queue'].includes(String(a.placement)), '写入模式无效')
      lead.placement = a.placement as Member['placement']
    }
    if (blank) {
      t.goal = t.project + ' · 新任务'
      if (a.forks) t.pendingForks = prepareForks(t, lead, a).specs
      s.save(t)
    } else startWork(t, lead, attached, a)
    return { id: t.id }
  }
  function startWork(t: Task, lead: Member, attached: string[] | undefined, a: Args) {
    if (!t.spec && lead.agent !== 'action' && !t.planId) {
      t.spec = clarify(s, t.owner, t.core!, { goal: t.goal, criteria: t.criteria, answers: [] })
      if (t.spec.pending) {
        t.spec.initial = true
        t.spec.attachments = attached
        if (a.forks) t.pendingForks = prepareForks(t, lead, a).specs
        t.state = 'waiting'
        s.event(t, 'clarification', 'system', t.spec.pending.text)
        return
      }
    }
    const sent = s.event(t, 'goal', t.owner, t.goal, { attachments: attached })
    schedule(
      t,
      lead,
      t.goal +
        '\n验收条件：' +
        t.criteria +
        (a.forks
          ? '\n已同时启动分身，用 get_task 核对分工。请等所有分身回传，再统一汇总。不要重复创建。'
          : ''),
      0,
      undefined,
      [],
      false,
      false,
      { seq: sent.seq, attachments: attached },
    )
    if (a.forks) forkAgents(t, lead, a, 0)
  }
  const plans = planner(s, online, create, (t, a) => {
    user(t, a, t.owner, undefined, true)
  })
  function grant(t: Task, a: Args, by: string): AgentGrant {
    check(
      t.revision === a.revision &&
        !t.teamId &&
        !t.general &&
        !t.discussion &&
        ['working', 'review', 'waiting'].includes(t.state),
      '只允许在活动任务中授权',
      409,
    )
    const match = targets(by).find(
      (x) => x.nodeId === a.nodeId && x.workspaceId === a.workspaceId && x.agent === a.agent,
    )
    check(match, '请选择自己的在线客户端', 403)
    const d = devices(by).find((d) => d.id === match.nodeId)!
    return {
      id: uid(),
      memberId: uid(),
      taskId: t.id,
      workspaceId: match.workspaceId,
      nodeId: d.id,
      agent: match.agent,
      owner: by,
      principal: t.owner,
      version: d.version,
    }
  }
  function retire(t: Task, m: Member) {
    check(
      !m.binding && (m.role === 'peer' || !!m.grant || !!m.shareId || !!m.bot?.temporary),
      '该成员不可移除',
      409,
    )
    schedule(t, m, '', 0, undefined, [], false, true)
    if (m.grant || m.shareId || m.bot?.temporary)
      for (const assignment of t.assignments.filter((x) => x.memberId === m.id && !x.result))
        assignment.result = '授权已撤回，分工取消'
    delete m.chatGrant
    m.binding = 'retired'
    m.offered = false
    s.event(t, 'leave', m.id, '已撤回本房间的 Agent')
  }
  const chat = groupChat(
    s,
    online,
    devices,
    (t, a, by) => (by ? addMember(t, a, 'peer', by) : resolveMember(t, a, 'peer')),
    (t, target, text, direct, turn) => {
      const assignment = t.assignments.findLast(
        (x) => x.memberId === target.id && x.revision === t.revision && !x.result,
      )
      schedule(t, target, text, 0, assignment?.id, [], direct, false, turn)
    },
    (t, m) => {
      schedule(t, m, '', 0, undefined, [], false, true)
    },
  )
  function withdrawTeam(teamId: string, ids: string[], departing?: string) {
    if (departing)
      s.run(
        "DELETE FROM mentions WHERE person=? AND task IN (SELECT id FROM tasks WHERE json_extract(data,'$.teamId')=?)",
        departing,
        teamId,
      )
    const tasks = s.all<Task>(
      "SELECT data FROM tasks WHERE json_extract(data,'$.teamId')=? AND json_extract(data,'$.state') NOT IN ('done','cancelled','stopping')",
      teamId,
    )
    for (const t of tasks) {
      if (departing) {
        chat.removeSponsor(t, departing)
        s.run('DELETE FROM invites WHERE task=? AND owner=?', t.id, departing)
        for (const m of t.members.filter((m) => m.binding === 'joined' && m.sponsor === departing))
          detach(s, t, m)
        s.run('DELETE FROM directories WHERE task=? AND owner=?', t.id, departing)
      }
      if (t.owner === departing) {
        user(t, { action: 'cancel', revision: t.revision })
        continue
      }
      for (const m of t.members.filter((m) => !m.binding && m.shareId && ids.includes(m.shareId))) {
        retire(t, m)
        if (m.role === 'lead') {
          t.state = 'waiting'
          delete t.proposal
          s.event(t, 'waiting', 'system', '主控已撤回共享，请改派主控或取消任务')
        }
      }
    }
  }
  function withdraw(t: Task, person: string) {
    chat.removeSponsor(t, person)
    s.run('DELETE FROM directories WHERE task=? AND owner=?', t.id, person)
    if (['done', 'cancelled'].includes(t.state)) return
    for (const m of t.members.filter((m) => m.sponsor === person && !m.binding)) retire(t, m)
  }
  function user(t: Task, a: Args, by = t.owner, permission?: AgentGrant, automated = false) {
    check(!t.skillReview, '请从原客户端操作 Skill 联审', 409)
    check(t.revision === a.revision, '任务版本已变化，请刷新', 409)
    check(!['done', 'cancelled', 'stopping'].includes(t.state), '任务已结束或正在停止', 409)
    if (t.spec?.pending && !['cancel', 'clear_context', 'stop'].includes(String(a.action))) {
      check(
        by === t.owner && (a.action === 'clarify' || a.action === 'message'),
        '请先由发起人回答当前问题',
        409,
      )
      const spec = t.spec
      const text = str(a.answer ?? a.text, 1200)
      if (a.action === 'message') {
        const key = 'msg:' + t.id + ':' + (t.general ? '' : by + ':') + str(a.messageId, 100)
        if (!s.run('INSERT OR IGNORE INTO seen VALUES(?)', key).changes) return
      }
      answer(spec, {
        questionId: a.action === 'message' ? spec.pending!.id : a.questionId,
        answer: text,
      })
      t.state = 'working'
      s.event(t, 'clarified', by, text)
      if (spec.initial) {
        clarify(s, t.owner, t.core!, spec)
        if (spec.pending) {
          t.state = 'waiting'
          s.event(t, 'clarification', 'system', spec.pending.text)
          return
        }
        delete spec.initial
        const forks = t.pendingForks
        delete t.pendingForks
        t.goal = describeGoal(spec)
        startWork(t, t.members[0], spec.attachments, { forks })
        return
      }
      const lead = t.general ? manager(t, devices(t.owner)) : t.members[0]
      const prompt = '用户已回答，继续同一目标。\n' + describeGoal(spec)
      const sent = s.event(t, 'message', by, prompt, { target: lead.id })
      return {
        runId: schedule(t, lead, prompt, 0, undefined, [], false, false, {
          seq: sent.seq,
          attachments: spec.attachments,
        }),
      }
    }
    if (a.action === 'clarify') check(false, '本轮问题已回答', 409)
    if (t.review && !['accept', 'cancel'].includes(String(a.action))) return reviews.action(t, by, a)
    if (a.action === 'edit_message') return editMessage(s, t, by, a)
    if (a.action === 'regenerate') {
      const next = regenerate(s, t, by, a)
      if (next)
        return {
          runId: schedule(t, next.member, next.prompt, 0, undefined, [], false, false, {
            seq: next.sourceSeq,
            attachments: next.attachments,
            nativeSkills: next.nativeSkills,
          }),
        }
      return
    }
    if (a.action === 'skills') {
      check(t.owner === by && !t.review, '只有发起人可以为聊天和任务选择技能', 403)
      t.skills = pickSkills(s, by, t.teamId, a.skills)
      s.event(
        t,
        'skills',
        'system',
        t.skills.length
          ? '本房间使用技能 · ' + t.skills.map((x) => x.name + ' v' + x.version).join('、')
          : '已移除本房间的技能',
      )
      return
    }
    if (a.action === 'chat_permission') return chat.permissions.update(t, by, str(a.target), a.enabled)
    if (a.action === 'moderator') return chat.configure(t, by, a)
    if (a.action === 'detach') {
      const m = member(t, a.target)
      check(by === t.owner || by === m.sponsor, '只能解除自己的会话绑定', 403)
      return detach(s, t, m)
    }
    check(
      by === t.owner ||
        (t.teamId && t.discussion && a.action === 'add_peer' && s.inTeam(by, t.teamId)) ||
        ['message', 'bring', 'withdraw', 'offer'].includes(String(a.action)),
      '只有房主可以管理任务或使用房主的设备',
      403,
    )
    if (t.general) {
      if (a.action === 'remember' || a.action === 'forget') return memory(s, t, a)
      if (a.action === 'clear_context') {
        delete t.spec
        t.contextAfter = t.seq
        s.event(t, 'memory', 'system', '已开启新话题，保留长期记忆')
        return
      }
      if (a.action === 'stop') {
        const m = t.members.at(-1)
        check(m, '还没有运行的主管')
        return { runId: schedule(t, m, '', 0, undefined, [], false, true) }
      }
      check(a.action === 'message', '总聊只接收消息和记忆操作')
      const m = manager(t, devices(t.owner))
      const text = str(a.text)
      if (
        !s.run('INSERT OR IGNORE INTO seen VALUES(?)', 'msg:' + t.id + ':' + str(a.messageId, 100))
          .changes
      )
        return
      const ref = replyTo(s, t, a.replyTo)
      const attachments = messageAttachments(s, t, a, by)
      t.core = settings(s, t.owner).active
      t.spec = { goal: text, criteria: '', answers: [], attachments }
      if (!ref && !attachments?.length) clarify(s, t.owner, t.core, t.spec)
      if (t.spec.pending) {
        s.event(t, 'message', t.owner, text, { attachments })
        s.event(t, 'clarification', 'system', t.spec.pending.text)
        return
      }
      s.event(t, 'message', t.owner, text, { target: m.id, replyTo: ref, attachments })
      return {
        runId: schedule(t, m, quotedPrompt(s, t, ref, text), 0, undefined, [], false, false, {
          seq: t.seq,
          attachments,
        }),
      }
    }
    if (t.teamId)
      check(
        !['bring', 'offer', 'withdraw', 'delegate_member'].includes(String(a.action)),
        '请在团队页管理共享',
        403,
      )
    if (t.awaitingFirstMessage && !t.discussion && a.action !== 'cancel') {
      check(by === t.owner, '请等待发起人设置任务目标', 403)
      const lead = t.members[0]
      check(!lead.binding, '主控已不可用，请取消任务后重新选择', 409)
      if (lead.action) {
        check(a.action === 'start_action', '请确认运行登记动作')
        t.goal = '运行 ' + lead.action.id
      } else {
        check(a.action === 'message', '请先发送任务目标')
        t.goal = str(a.text)
        if (
          !s.run(
            'INSERT OR IGNORE INTO seen VALUES(?)',
            'msg:' + t.id + ':' + by + ':' + str(a.messageId, 100),
          ).changes
        )
          return
      }
      const forks = t.pendingForks
      delete t.pendingForks
      delete t.awaitingFirstMessage
      startWork(t, lead, lead.action ? undefined : messageAttachments(s, t, a, by), { forks })
      return
    }
    if (a.action === 'bring') {
      const match = targets(by).find(
        (x) => x.nodeId === a.nodeId && x.workspaceId === a.workspaceId && x.agent === a.agent,
      )
      check(match, '只能带入自己的在线客户端', 403)
      check(
        !t.members.some(
          (m) =>
            !m.binding &&
            m.nodeId === a.nodeId &&
            m.workspaceId === a.workspaceId &&
            m.agent === a.agent,
        ),
        '此成员已在房间中',
        409,
      )
      const m: Member = {
        id: permission?.memberId ?? uid(),
        grant: permission,
        nodeId: match.nodeId,
        nodeName: match.nodeName,
        agent: match.agent,
        workspaceId: match.workspaceId,
        sponsor: by,
        offered: !permission,
        localProject: match.project,
        role: permission ? 'worker' : 'peer',
        delivery: match.delivery,
      }
      t.members.push(m)
      chat.permissions.inherit(t, m)
      rememberAgent(s, by, t, m)
      if (permission) {
        check(
          permission.principal === t.owner &&
            permission.taskId === t.id &&
            permission.owner === by &&
            permission.agent === m.agent &&
            permission.workspaceId === m.workspaceId &&
            permission.nodeId === m.nodeId,
          '授权对象不匹配',
          403,
        )
        s.event(t, 'join', m.id, by + ' 已授权房主与主控向此成员委派本任务')
        return { memberId: m.id }
      }
      s.event(t, 'join', m.id, by + ' 带入了平级成员，仅在本房间接受提问')
      if (!t.awaitingFirstMessage) schedule(t, m, '加入平级交流，先阅读话题并简述你的观点：' + t.goal, 0)
      return
    }
    if (a.action === 'withdraw' || a.action === 'offer') {
      const m = member(t, a.target)
      check(
        (m.role === 'peer' || (m.grant && a.action === 'withdraw')) &&
          !m.binding &&
          (m.sponsor ?? t.owner) === by,
        '只能管理自己的平级成员',
        403,
      )
      if (a.action === 'withdraw') return retire(t, m)
      m.offered = a.enabled === true
      s.event(t, 'share', m.id, m.offered ? '允许房间成员向我提问' : '已停止接受其他账号的提问')
      return
    }
    if (t.discussion) {
      check(
        ['message', 'add_peer', 'end', 'cancel', 'detach'].includes(String(a.action)),
        '讨论没有主控、分工或验收环节',
        409,
      )
      if (a.action === 'add_peer') {
        if (a.fork !== undefined) check(by === t.owner, '只能由房主创建本房间的临时分身', 403)
        const size = t.members.length
        const peer = addMember(t, a, 'peer', by)
        check(t.members.length > size, '该成员已在讨论中')
        s.event(t, 'join', peer.id, '加入平级讨论')
        if (!t.awaitingFirstMessage) schedule(t, peer, '加入讨论：' + t.goal, 0)
        return
      }
      if (a.action === 'end') {
        check(
          s.runs(t.id).every((r) => terminal(r.stage)),
          '请等当前回复结束，或取消讨论',
          409,
        )
        t.state = 'done'
        for (const m of t.members) delete m.chatGrant
        s.event(t, 'done', t.owner, '讨论结束')
        captureLearning(s, t)
        for (const m of t.members) {
          if (m.binding === 'joined') detach(s, t, m)
          else if (!m.binding && !t.awaitingFirstMessage)
            schedule(t, m, '', 0, undefined, [], false, true)
        }
        return
      }
    }
    const lead = t.members[0]
    if (a.action === 'fork_codex') return forkAgents(t, lead, a, 0)
    if (a.action === 'stop_fork') {
      const fork = member(t, a.target)
      check(fork.bot?.temporary && fork.role === 'worker', '请选择临时分身')
      retire(t, fork)
      return
    }
    if (a.action === 'delegate_team' || a.action === 'delegate') {
      check(
        !!t.teamId === (a.action === 'delegate_team') &&
          !lead.binding &&
          lead.agent !== 'action' &&
          by === t.owner,
        '请先选择有效的主控',
        403,
      )
      const worker = addMember(t, a, 'worker')
      check(worker.role === 'worker', '不能分配给主控')
      return delegateTo(t, lead, worker, a, 0)
    }
    if (a.action === 'delegate_member') {
      const target = member(t, a.target)
      check(target.grant && !target.binding && by === t.owner, '未获得成员授权', 403)
      return delegateTo(t, lead, target, a, 0)
    }
    if (a.action === 'run_action') return runAction(t, a, 0)
    if (a.action === 'handoff') {
      const newLead = addMember(t, a, 'lead')
      check(newLead.id !== lead.id, '请选择其他主控')
      check(
        !t.assignments.some((x) => x.revision === t.revision && x.memberId === newLead.id && !x.result),
        '目标成员仍有待处理的分工',
        409,
      )
      const history = s
        .events(t.id)
        .filter((e) => ['message', 'result', 'revision', 'completed', 'review'].includes(e.kind))
        .slice(-8)
        .map((e) => e.text.slice(0, 800))
      if (!lead.binding) schedule(t, lead, '', 0, undefined, [], false, true)
      lead.binding = 'retired'
      lead.role = 'worker'
      newLead.role = 'lead'
      t.members = [newLead, ...t.members.filter((m) => m !== newLead)]
      delete t.proposal
      t.state = 'working'
      s.event(t, 'handoff', t.owner, '已改派主控到 ' + newLead.nodeName + ' / ' + newLead.agent, {
        target: newLead.id,
      })
      schedule(
        t,
        newLead,
        '接手已有任务，先调用 get_task 核对现状。不要重复已有工作。' +
          JSON.stringify({ goal: t.goal, criteria: t.criteria, history }),
        0,
      )
      return
    }
    if (a.action === 'cancel' || a.action === 'accept') {
      if (a.action === 'accept') {
        check(
          t.state === 'review' && t.proposal?.revision === t.revision,
          '当前版本还没有有效的验收申请',
          409,
        )
        check(
          JSON.stringify(a.artifacts) === JSON.stringify(t.proposal.artifacts),
          '验收文件已变化，请刷新',
          409,
        )
        check(
          s
            .runs(t.id)
            .filter((r) => r.revision === t.revision)
            .every((r) => terminal(r.stage) || (!!t.review && r.stage === 'unknown')),
          '请等待本轮结束',
          409,
        )
        t.state = 'done'
        s.event(
          t,
          'done',
          automated ? 'system' : t.owner,
          automated ? '独立复核通过 · ' + a.reason : '已确认完成',
          { automated },
        )
        captureLearning(s, t)
      } else {
        for (const m of t.members) delete m.chatGrant
        if (t.awaitingFirstMessage && !s.runs(t.id).length) {
          for (const m of t.members) if (m.binding === 'joined') detach(s, t, m)
          t.state = 'cancelled'
          s.event(t, 'cancelled', t.owner, '已取消')
          return
        }
        t.state = 'stopping'
        s.event(t, 'stopping', t.owner, '已请求取消')
      }
      for (const m of t.members) {
        if (m.binding === 'joined') detach(s, t, m)
        else if (!m.binding) schedule(t, m, '', 0, undefined, [], false, true)
      }
      finishStop(t)
    } else if (a.action === 'revise' || a.action === 'return') {
      if (a.action === 'return') check(t.state === 'review', '当前没有待验收结果', 409)
      const reason = str(a.text)
      t.criteria = reason
      if (a.goal) t.goal = str(a.goal)
      t.revision++
      t.state = 'working'
      delete t.proposal
      t.spec = { goal: t.goal, criteria: t.criteria, answers: [] }
      s.event(t, 'revision', automated ? 'system' : t.owner, reason, { automated })
      schedule(
        t,
        lead,
        '目标或验收条件已变更。重新检查、交付并安排复测。目标：' + t.goal + '\n验收条件：' + reason,
        0,
      )
    } else {
      check(a.action === 'message', '无效动作')
      return chat.send(t, a, by)
    }
  }
  function receipt(d: Device, r: Receipt) {
    const { cmd, job } = s.command(str(r.commandId), d.id)
    if (
      terminal(job.stage) ||
      !s.run('INSERT OR IGNORE INTO seen VALUES(?)', 'ack:' + d.id + ':' + str(r.id)).changes
    )
      return
    const t = s.load(cmd.taskId)
    if (cmd.review) {
      if (
        r.stage === 'completed' &&
        t.members.find((m) => m.id === cmd.memberId)?.binding === 'retired'
      ) {
        r.stage = 'stopped'
        r.text = '该成员已撤回，结果不再采纳'
      }
      reviews.receive(t, cmd, r)
    }
    if (r.work) {
      job.work = r.work
      const text = { current: '当前目录', worktree: '独立工作树', patch: '补丁复测副本' }[r.work.mode]
      s.event(
        t,
        'workspace',
        job.memberId,
        text +
          (r.work.base ? ' · ' + r.work.base.slice(0, 9) : '') +
          (r.work.dirty ? ' · 有未提交修改' : ''),
        { runId: job.id },
      )
    }
    if (r.exitCode !== undefined) job.exitCode = r.exitCode
    if (r.access) {
      job.access = r.access
      s.event(t, 'access', job.memberId, r.access.verification, {
        runId: job.id,
        revision: job.revision,
      })
    }
    if (r.stage) {
      check(
        ['received', 'pending', 'accepted', 'completed', 'failed', 'stopped', 'unknown'].includes(
          r.stage,
        ),
        '无效运行状态',
      )
      job.stage = r.stage
      if (job.stage === 'failed' || job.stage === 'unknown') job.reason = r.text
      s.event(t, r.stage, job.memberId, r.text ?? '', {
        runId: job.id,
        revision: job.revision,
        sourceSeq: cmd.sourceSeq,
      })
    }
    recordActivity(job, r)
    s.run('UPDATE commands SET run=? WHERE id=?', JSON.stringify(job), cmd.commandId)
    if (
      cmd.action &&
      cmd.type === 'run.start' &&
      cmd.revision === t.revision &&
      t.state === 'working' &&
      ['completed', 'failed'].includes(job.stage) &&
      !member(t, cmd.memberId).binding
    ) {
      const reports = t.artifacts.filter((f) => f.runId === job.id)
      const lead = t.members[0]
      if (lead.agent === 'action' && job.stage === 'completed') {
        t.proposal = {
          revision: t.revision,
          artifacts: reports.map((f) => f.id),
          summary: '登记动作执行成功',
        }
        t.state = 'review'
        s.event(t, 'review', lead.id, t.proposal.summary)
      } else if (
        lead.agent !== 'action' &&
        devices(t.owner).some((d) => d.online && d.id === lead.nodeId)
      ) {
        schedule(
          t,
          lead,
          '登记动作执行结束：' +
            (r.text ?? job.stage) +
            '。报告 ID：' +
            reports.map((f) => f.id).join(','),
          cmd.depth + 1,
          undefined,
          reports,
        )
      }
    }
    finishStop(t)
  }
  function finishStop(t: Task) {
    if (t.state === 'stopping') {
      const stops = s.all<Run>(
        "SELECT run AS data FROM commands WHERE task=? AND json_extract(command,'$.type')='run.stop'",
        t.id,
      )
      if (
        t.members
          .filter((m) => !m.binding)
          .every((m) => stops.findLast((j) => j.memberId === m.id)?.stage === 'stopped')
      ) {
        t.state = 'cancelled'
        s.event(t, 'cancelled', 'system', '所有设备已确认停止')
      }
    }
  }
  function context(d: Device, commandId: string) {
    if (commandId.startsWith('join-')) return attached(s, d, commandId)
    const { cmd, job } = s.command(commandId, d.id)
    const t = s.room(cmd.principalId, cmd.taskId)
    check(
      d.enabled &&
        d.version === cmd.policyVersion &&
        !terminal(job.stage) &&
        job.stage !== 'unknown' &&
        cmd.type === 'run.start',
      '命令已失效',
      403,
    )
    check(
      !['done', 'stopping', 'cancelled'].includes(t.state) && cmd.revision === t.revision,
      '任务已结束或版本过期',
      409,
    )
    const m = member(t, cmd.memberId)
    check(
      approvedTurn(t, m, cmd) &&
        (!cmd.execution ||
          (d.chatPermissions &&
            !d.paused &&
            (!t.teamId || teamPermission(s, t, m, d)?.mode === 'work'))),
      '本群执行权限已撤回',
      403,
    )
    check(
      !m.binding &&
        cmd.role === m.role &&
        m.nodeId === d.id &&
        (t.teamId ? t.owner : (m.grant?.principal ?? m.sponsor ?? t.owner)) === cmd.principalId &&
        (!t.teamId ||
          (cmd.team?.id === t.teamId && cmd.team.shareId === m.shareId && teamPermission(s, t, m, d))) &&
        (!m.grant || s.canRead(m.grant.owner, t)),
      '原成员已被改派',
      403,
    )
    return { t, m, cmd }
  }
  function publish(
    t: Task,
    cmd: Pick<Command, 'memberId' | 'runId' | 'inputs'>,
    data: Pick<Artifact, 'name' | 'kind' | 'sha256' | 'size' | 'base'>,
  ) {
    check(
      !t.general && !t.review && t.members.find((m) => m.id === cmd.memberId)?.role !== 'peer',
      '当前房间不接收运行附件',
    )
    check(['patch', 'file', 'report'].includes(data.kind), '无效文件类型')
    const file: Artifact = {
      ...data,
      id: uid(),
      memberId: cmd.memberId,
      runId: cmd.runId,
      revision: t.revision,
      inputs: cmd.inputs.map((f) => f.id),
    }
    if (t.state === 'review') {
      delete t.proposal
      t.state = 'working'
    }
    t.artifacts.push(file)
    s.event(t, 'artifact', cmd.memberId, file.name, { runId: cmd.runId, artifactId: file.id })
    return file
  }
  function prepareForks(t: Task, lead: Member, a: Args) {
    check(
      !t.discussion && !t.general && lead.agent === 'codex' && !lead.binding && lead.role === 'lead',
      '请先选择 Codex 主控',
      403,
    )
    const d = devices(lead.sponsor ?? t.owner).find((x) => x.id === lead.nodeId)
    check(d?.online && d.multiAgent && !d.paused, 'Codex 主机未就绪或需要升级助手', 409)
    if (t.teamId) {
      const share = teamPermission(s, t, lead, d)
      check(share && (share.owner === t.owner || share.allowForks), '该智能体未开放临时分身', 403)
    }
    check(Array.isArray(a.forks) && a.forks.length > 0, '请输入分身名称和分工目标')
    const specs = a.forks.map(forkSpec)
    const names = new Set(t.members.filter((m) => !m.binding && m.bot).map((m) => m.bot!.name))
    for (const spec of specs) {
      check(!names.has(spec.name), '房间里已有同名角色，请换个名字', 409)
      names.add(spec.name)
    }
    const workspace = d.workspaces.find((w) => w.id === lead.workspaceId && !w.missing)
    check(workspace, '项目目录不可用', 409)
    return { workspace, specs }
  }
  function forkAgents(t: Task, lead: Member, a: Args, depth: number) {
    check(depth <= 6, '当前自动交流已达上限，请由用户继续', 409)
    const { workspace, specs } = prepareForks(t, lead, a)
    const batch = uid()
    const workers = specs.map((spec) => {
      const worker: Member = {
        ...lead,
        id: uid(),
        role: 'worker',
        bot: newIdentity(t, spec, lead.bot?.id),
        placement: workspace.base ? 'worktree' : 'queue',
      }
      t.members.push(worker)
      delegateTo(t, lead, worker, { goal: spec.goal, inputs: a.inputs }, depth, batch)
      return { name: spec.name, memberId: worker.id }
    })
    return { batch, workers }
  }
  function delegateTo(t: Task, m: Member, worker: Member, a: Args, depth: number, batch?: string) {
    check(!worker.binding, '该成员已离开', 403)
    check(
      !devices(worker.sponsor ?? t.owner).find((d) => d.id === worker.nodeId)?.paused,
      '设备已暂停接单',
      409,
    )
    const inputs = strings(a.inputs ?? [])
    const artifacts = files(t, inputs)
    check(artifacts.filter((f) => f.kind === 'patch').length <= 1, '每次分工只能应用一个完整补丁')
    check(
      artifacts.every((f) => f.revision === t.revision),
      '需要重新发布当前版本',
      409,
    )
    const goal = str(a.goal)
    if (depth > 6) {
      t.state = 'waiting'
      s.event(t, 'limit', 'system', '连续唤醒已达 6 次，等待用户继续')
      return { state: t.state }
    }
    const x = { id: uid(), batch, memberId: worker.id, from: m.id, goal, inputs, revision: t.revision }
    if (t.state === 'review') {
      delete t.proposal
      t.state = 'working'
    }
    t.assignments.push(x)
    s.event(t, 'delegate', m.id, goal, { target: worker.id })
    const prompt = batch ? '任务总目标：' + t.goal + '\n你的分工：' + goal : goal
    schedule(t, worker, prompt + '\n验收条件：' + t.criteria, depth, x.id, artifacts)
    return x
  }
  function tool(d: Device, id: string, name: string, a: Args) {
    const { t, m, cmd } = context(d, id)
    const lead = t.members[0]
    const depth = cmd.depth + 1
    if (t.review) {
      check(
        name === 'review_context' &&
          cmd.review &&
          t.review.pending.some((p) => p.runId === cmd.runId && !p.error),
        '只能读取本次评审材料',
        403,
      )
      const r = t.review
      const initial =
        r.project && !cmd.review.patch
          ? {
              files: r.turns
                .filter((x) => x.round < r.round)
                .flatMap((x) =>
                  x.findings.map((f) => ({ path: f.file, start: Math.max(1, f.line - 12), count: 25 })),
                ),
            }
          : undefined
      return { prompt: reviewPrompt(s, t, m), initial }
    }
    if (name === 'ask_user') {
      check(
        m.role === 'lead' && !t.discussion && t.state === 'working' && !t.spec?.pending,
        '已有待答问题或无权追问',
        409,
      )
      if (t.general)
        check(
          cmd.sourceSeq ===
            s.events(t.id).findLast((e) => e.kind === 'message' && e.actor === t.owner)?.seq,
          '对话已更新',
          409,
        )
      const spec = (t.spec ??= { goal: t.goal, criteria: t.criteria, answers: [] })
      spec.pending = question(a as Question)
      if (!t.general) t.state = 'waiting'
      s.event(t, 'clarification', m.id, spec.pending.text)
      return { waiting: true }
    }
    if (t.spec?.pending && m.role === 'lead')
      check(
        ['get_task', 'get_overview', 'list_agents', 'read_inbox', 'get_context'].includes(name),
        '请先等待用户澄清',
        409,
      )
    if (t.planId) {
      check(!['fork_codex', 'run_action'].includes(name), '该操作不在本计划的批准范围', 403)
      if (name === 'delegate') {
        check(plans.approvedTarget(t, a), '只能向计划已批准的人员派工', 403)
      }
    }
    if (t.general) {
      if (['create_task', 'propose_plan', 'start_discussion', 'follow_task'].includes(name)) {
        const last = s.events(t.id).findLast((e) => e.kind === 'clarified' && e.actor === t.owner)
        check(!last || (cmd.sourceSeq ?? 0) > last.seq, '澄清前的指令已失效', 409)
      }
      switch (name) {
        case 'evolution_status':
          return evolutionStatus(s, t.owner)
        case 'start_evolution': {
          const source = s.events(t.id).findLast((e) => e.kind === 'message' && e.actor === t.owner)
          check(
            source && source.seq === cmd.sourceSeq && /进化|evol(?:ve|ution)/i.test(source.text),
            '需要本人在总聊明确提出进化实验',
            403,
          )
          check(
            s.run('INSERT OR IGNORE INTO seen VALUES(?)', 'experiment:' + t.id + ':' + source.seq)
              .changes,
            '本轮已创建实验',
            409,
          )
          return startExperiment(s, t.owner, a.goal)
        }
        case 'propose_plan':
          return plans.propose(t, cmd, a)
        case 'list_plans':
          return plans.list(t.owner)
        case 'get_overview':
          return { ...overview(s, t, cmd.sourceSeq!), goalSpec: t.spec, plans: plans.overview(t.owner) }
        case 'recall':
          return recall(s, t, a)
        case 'remember':
        case 'forget':
          return memory(s, t, { ...a, action: name })
        case 'list_agents':
          return [
            ...targets(t.owner),
            ...myTeams(s, t.owner, online).flatMap((team) =>
              team.targets
                .filter((x) => !x.blocked)
                .map((x) => ({
                  ...x,
                  canFork:
                    x.agent === 'codex' && !!x.multiAgent && (x.owner === t.owner || !!x.allowForks),
                  teamName: team.name,
                  workspace: x.alias,
                })),
            ),
          ]
        case 'list_actions':
          return listActions(t.owner)
        case 'inspect_task': {
          const task = s.room(t.owner, str(a.taskId))
          check(!task.general, '请指定任务房间')
          return {
            ...summary(task),
            criteria: task.criteria,
            members: task.members,
            artifacts: task.artifacts,
            proposal: task.proposal,
            latest: s
              .events(task.id)
              .filter((e) => e.text)
              .slice(-12),
          }
        }
        case 'read_project_memory':
        case 'save_project_memory': {
          const owner = a.owner ? str(a.owner, 64) : t.owner
          const project = s.projectName(owner, str(a.project, 128))
          check(s.canProject(t.owner, owner, project), '没有项目权限', 403)
          if (name === 'read_project_memory')
            return knowledge(s, owner, project).filter((n) => !n.nodeId)
          return editKnowledge(
            s,
            owner,
            project,
            { ...a, scope: 'project', remove: false },
            undefined,
            m,
          )
        }
        case 'start_discussion': {
          const task = create(t.owner, { ...a, discussion: true }, t.id)
          s.event(t, 'linked', 'system', '发起平级讨论 · ' + str(a.goal), { link: task.id })
          return task
        }
        case 'create_task': {
          const task = create(t.owner, a, t.id)
          s.event(t, 'linked', 'system', '已派工 · ' + str(a.goal), { link: task.id })
          return task
        }
        case 'follow_task': {
          const task = s.room(t.owner, str(a.taskId))
          check(!task.general, '请输入任务 ID')
          check(!task.spec?.pending, '等待用户澄清', 409)
          check(!task.awaitingFirstMessage, '请先在房间里发送第一条消息', 409)
          const message = { action: 'message', text: a.text, revision: task.revision, messageId: uid() }
          if (task.discussion) {
            check(['waiting', 'working'].includes(task.state), '群聊已关闭')
            chat.send(task, message, t.owner, true)
          } else user(task, message, t.owner)
          s.event(t, 'linked', 'system', '已追加说明 · ' + task.goal, { link: task.id })
          return { taskId: task.id }
        }
        default:
          check(false, '主管工具不可用', 403)
      }
    }
    if (name === 'check_execution') {
      check(cmd.execution && t.discussion, '本次没有本机执行授权', 403)
      return { approved: true }
    }
    if (name === 'leave_task') return detach(s, t, m)
    if (m.role === 'peer')
      check(
        [
          'get_task',
          'list_members',
          'read_inbox',
          'send_message',
          'get_context',
          'read_project_memory',
          'save_project_memory',
        ].includes(name),
        '平级讨论只支持交流与记忆',
        403,
      )
    switch (name) {
      case 'get_context':
        return contextFor(s, t, m)
      case 'read_project_memory':
        return memberNotes(s, t, m)
      case 'save_project_memory': {
        const principal = m.sponsor ?? t.owner
        if (t.teamId) {
          check(
            a.scope === 'project' && s.inTeam(principal, t.teamId),
            '团队房间只能写团队项目记忆',
            403,
          )
          return editKnowledge(s, t.teamId, t.project, { ...a, remove: false }, t, m)
        }
        check(
          a.scope === 'folder' || s.canProject(principal, t.owner, t.project),
          '需要项目共享权限',
          403,
        )
        const folder = a.scope === 'folder'
        return editKnowledge(
          s,
          folder ? principal : t.owner,
          folder ? (m.localProject ?? t.project) : t.project,
          { ...a, remove: false },
          t,
          m,
        )
      }
      case 'get_task':
        return {
          discussion: !!t.discussion,
          taskId: t.id,
          project: t.project,
          teamId: t.teamId,
          goal: t.goal,
          criteria: t.criteria,
          goalSpec: t.spec,
          revision: t.revision,
          me: m,
          assignments: t.assignments,
          artifacts: t.artifacts,
        }
      case 'list_members':
        return t.members
      case 'read_inbox':
        return s
          .events(t.id, Number(a.after ?? 0))
          .filter((e) =>
            [
              'goal',
              'message',
              'edited',
              'revision',
              'result',
              'delegate',
              'artifact',
              'knowledge',
              'completed',
              'handoff',
              'join',
            ].includes(e.kind),
          )
          .slice(-60)
      case 'send_message': {
        const text = str(a.text)
        const target = a.target ? member(t, a.target) : undefined
        check(target?.id !== m.id, '不能唤醒自己')
        s.event(t, 'message', m.id, text, { target: target?.id })
        if (target) {
          check(
            target.offered ||
              (m.sponsor ?? t.owner) === (target.sponsor ?? t.owner) ||
              (m.role === 'lead' &&
                (target.grant?.principal === t.owner || (!!t.teamId && target.role === 'worker'))),
            '对方没有在本房间开放跨账号提问',
            403,
          )
          if (t.discussion && t.state === 'waiting') return { state: t.state }
          check(target.agent !== 'action', '请使用 run_action')
          const assignment = t.assignments.findLast(
            (x) => x.memberId === target.id && x.revision === t.revision && !x.result,
          )
          schedule(t, target, text, depth, assignment?.id)
        }
        return { state: t.state }
      }
      case 'submit_result': {
        if (m.binding === 'joined') {
          const text = str(a.summary)
          const outputs = files(t, strings(a.outputs ?? []))
          check(
            outputs.every((f) => f.memberId === m.id && f.revision === t.revision),
            '无效交付物',
          )
          s.event(t, 'result', m.id, text, { target: lead.id })
          if (lead.agent !== 'action')
            schedule(t, lead, '已有会话提交：' + text, depth, undefined, outputs)
          return { state: t.state }
        }
        const x = t.assignments.find(
          (x) => x.id === cmd.assignmentId && x.memberId === m.id && x.revision === t.revision,
        )
        check(x && !x.result, '分工已结束或未绑定')
        const outputs = strings(a.outputs ?? [])
        check(
          files(t, outputs).every(
            (f) =>
              f.memberId === m.id &&
              f.revision === t.revision &&
              x.inputs.every((i) => f.inputs.includes(i)),
          ),
          '报告与分工输入不匹配',
          409,
        )
        x.result = str(a.summary)
        x.outputs = outputs
        s.event(t, 'result', m.id, x.result, { runId: cmd.runId, target: lead.id })
        if (x.batch) {
          const group = t.assignments.filter((j) => j.batch === x.batch)
          if (group.every((j) => j.result) && !lead.binding) {
            const summary = group.map((j) => ({
              name: member(t, j.memberId).bot!.name,
              result: j.result,
              outputs: j.outputs,
            }))
            const ids = [...new Set(group.flatMap((j) => j.outputs ?? []))]
            schedule(
              t,
              lead,
              '本组分身已完成。请核对结果、产物和待办，统一汇总。' + JSON.stringify(summary),
              depth,
              undefined,
              files(t, ids),
            )
          }
          return { state: t.state, remaining: group.filter((j) => !j.result).length }
        }
        if (!lead.binding)
          schedule(
            t,
            lead,
            '协作者已提交结果：' +
              x.result +
              '\n输出文件 ID：' +
              outputs.join(',') +
              '。检查并在满足要求后调用 submit_for_acceptance。',
            depth,
            undefined,
            files(t, outputs),
          )
        return { state: t.state }
      }
    }
    check(m.role === 'lead' && m.agent !== 'action', '只有主 Agent 可以执行', 403)
    switch (name) {
      case 'fork_codex':
        return forkAgents(t, lead, a, depth)
      case 'list_actions':
        return t.teamId ? [] : listActions(t.owner, t.project)
      case 'run_action':
        return runAction(t, a, depth)
      case 'list_agents':
        if (t.teamId)
          return teamTargets(s, t.teamId, online).filter(
            (x) => x.project === t.project && !x.blocked && x.mode === 'work' && x.shareId !== m.shareId,
          )
        return [
          ...t.members
            .filter(
              (x) =>
                x.grant &&
                !x.binding &&
                devices(x.grant.owner).some((d) => d.id === x.nodeId && d.online && !d.paused),
            )
            .map((x) => ({ memberId: x.id, nodeName: x.nodeName, agent: x.agent, scope: 'task' })),
          ...targets(t.owner, t.project).filter(
            (x) =>
              x.nodeId !== m.nodeId ||
              x.agent !== m.agent ||
              x.workspaceId !== m.workspaceId ||
              x.botId !== m.bot?.id,
          ),
        ]
      case 'delegate': {
        const worker = a.memberId ? member(t, a.memberId) : resolveMember(t, a, 'worker')
        if (worker.sponsor && !t.teamId)
          check(
            worker.grant && worker.grant.principal === t.owner && worker.grant.taskId === t.id,
            '不具备派工权',
            403,
          )
        check(worker.role === 'worker', '不能分配给自己')
        return delegateTo(t, m, worker, a, depth)
      }
      case 'submit_for_acceptance': {
        const artifacts = strings(a.artifacts ?? [])
        const chosen = files(t, artifacts)
        check(
          chosen.every((f) => f.revision === t.revision),
          '验收文件版本已过期',
          409,
        )
        const work = t.assignments.filter((x) => x.revision === t.revision)
        check(
          work.every((x) => x.result),
          '还有分工未完成',
          409,
        )
        for (const f of chosen) {
          if (f.kind === 'report')
            check(
              f.inputs.every((i) => artifacts.includes(i)),
              '报告缺少对应输入',
              409,
            )
          if (f.kind === 'patch' && work.length)
            check(
              chosen.some(
                (r) =>
                  r.kind === 'report' &&
                  r.inputs.includes(f.id) &&
                  r.memberId !== m.id &&
                  (work.some((x) => x.outputs?.includes(r.id)) ||
                    s.runs(t.id).some((j) => j.id === r.runId && j.exitCode === 0)),
              ),
              '补丁需有匹配的独立复测报告',
              409,
            )
        }
        const latest = t.artifacts.findLast((f) => f.kind === 'patch' && f.revision === t.revision)
        check(!latest || artifacts.includes(latest.id), '请提交最新补丁', 409)
        t.proposal = { summary: str(a.summary), revision: t.revision, artifacts }
        t.state = 'review'
        s.event(t, 'review', m.id, t.proposal.summary)
        return { state: t.state }
      }
      default:
        throw Object.assign(new Error('工具不存在'), { statusCode: 404 })
    }
  }
  return {
    plans,
    chat,
    grant,
    devices,
    create,
    user,
    receipt,
    context,
    publish,
    tool,
    files,
    withdraw,
    withdrawTeam,
  }
}
