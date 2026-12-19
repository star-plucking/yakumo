import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Task, ReviewTurn, Finding } from '../packages/protocol/index.ts'
import { store } from '../apps/hub/src/store.ts'
import { captureLearning, decideLearning, learningList } from '../apps/hub/src/learning.ts'
import { library, editSkill, pickSkills, activeSkills } from '../apps/hub/src/skills.ts'
import { editKnowledge, knowledge } from '../apps/hub/src/knowledge.ts'
import { rooms } from '../apps/hub/src/rooms.ts'
import { createTeam } from '../apps/hub/src/teams.ts'

function fixture(ctx: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'yakumo-learning-'))
  const s = store(dir)
  ctx.after(() => {
    s.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  for (const who of ['owner', 'creator', 'guest']) s.createUser(who)
  s.run(
    'INSERT INTO devices VALUES(?,?,?,?)',
    'n',
    'owner',
    'key',
    JSON.stringify({ enabled: true, workspaces: [{ id: 'w', project: 'CSV' }] }),
  )
  const t: Task = {
    id: 'case01',
    revision: 1,
    state: 'review',
    project: 'CSV',
    goal: '导出编码',
    owner: 'owner',
    criteria: '',
    members: [],
    assignments: [],
    artifacts: [],
    seq: 0,
    proposal: {
      revision: 1,
      artifacts: [],
      summary: '结论：导出文件采用 UTF-8 编码。\n私聊凭证 abc123',
    },
  }
  const room = rooms(s, () => false)
  const finish = () =>
    s.transaction(() =>
      room.user(t, { revision: 1, action: t.discussion ? 'end' : 'accept', artifacts: [] }),
    )
  const draft = (kind: 'memory' | 'skill', by = 'owner') =>
    learningList(s, by).find((x) => x.kind === kind)!
  const decide = (kind: 'memory' | 'skill', action: string, by = 'owner') =>
    s.transaction(() => decideLearning(s, by, { ...draft(kind, by), action }))
  return { s, t, finish, draft, decide }
}

test('交付确认只生成草稿，私有项目的受邀者无法查看或确认。版本受保护，撤回不覆盖人工修改', (ctx) => {
  const { s, t, finish, draft, decide } = fixture(ctx)
  captureLearning(s, t)
  assert.deepEqual(learningList(s, t.owner), [])
  finish()
  captureLearning(s, t)
  const drafts = learningList(s, t.owner)
  assert.equal(drafts.length, 2)
  assert.ok(drafts.every((x) => x.status === 'pending'))
  assert.doesNotMatch(JSON.stringify(drafts), /abc123/)
  assert.match(draft('memory').body, /UTF-8/)
  assert.match(draft('skill').body, /空值/)
  assert.deepEqual(knowledge(s, 'owner', 'CSV'), [])
  assert.equal(library(s, 'owner').filter((x) => !x.builtin).length, 0)
  s.run("INSERT INTO shares VALUES('owner','CSV','','guest')")
  assert.deepEqual(learningList(s, 'guest'), [])
  const old = draft('memory')
  assert.throws(() => decideLearning(s, 'guest', { ...old, action: 'publish' }), /没有这条候选/)
  decideLearning(s, 'owner', { ...old, name: '导出约定', body: '编码须统一。', action: 'save' })
  assert.throws(() => decideLearning(s, 'owner', { ...old, action: 'publish' }), /已更新/)
  decide('memory', 'publish')
  const [note] = knowledge(s, 'owner', 'CSV')
  assert.equal(note.label, '导出约定')
  assert.equal(note.value, '编码须统一。')
  assert.equal(note.source, t.id)
  assert.throws(() => decide('memory', 'publish'), /已处理/)
  decide('memory', 'withdraw')
  assert.deepEqual(knowledge(s, 'owner', 'CSV'), [])
  decide('memory', 'reopen')
  decide('memory', 'publish')
  const [published] = knowledge(s, 'owner', 'CSV')
  editKnowledge(s, 'owner', 'CSV', { ...published, scope: 'project', value: '手动更新' })
  assert.equal(draft('memory').availability, 'changed')
  assert.throws(() => decide('memory', 'withdraw'), /发生变化/)
  assert.equal(knowledge(s, 'owner', 'CSV')[0].value, '手动更新')
  assert.equal(s.runs(t.id).length, 0)
})

test('候选被拒绝后可恢复，停用或删除技能阻止新派发，常规编辑保留历史快照', (ctx) => {
  const { s, t, finish, draft, decide } = fixture(ctx)
  finish()
  decide('skill', 'reject')
  assert.throws(() => decide('skill', 'publish'), /已处理/)
  decide('skill', 'reopen')
  decide('skill', 'publish')
  const skill = () => library(s, 'owner').find((x) => !x.builtin)!
  const selected = pickSkills(s, 'owner', undefined, [skill()])
  assert.deepEqual(skill().source, { taskId: t.id, revision: 1, seq: t.seq })
  decide('skill', 'withdraw')
  assert.deepEqual(activeSkills(s, selected), [])
  decide('skill', 'reopen')
  decide('skill', 'publish')
  const next = pickSkills(s, 'owner', undefined, [skill()])
  editSkill(s, 'owner', { ...skill(), instructions: '检查示例输入。', source: { taskId: 'forged' } })
  assert.equal(skill().source?.taskId, t.id)
  assert.deepEqual(activeSkills(s, next), next)
  assert.equal(draft('skill').availability, 'changed')
  assert.throws(() => decide('skill', 'withdraw'), /发生变化/)
  editSkill(s, 'owner', { ...skill(), disabled: true })
  assert.equal(draft('skill').availability, 'disabled')
  assert.throws(() => pickSkills(s, 'owner', undefined, [skill()]), /停用/)
  assert.deepEqual(activeSkills(s, next), [])
  editSkill(s, 'owner', { ...skill(), disabled: false })
  assert.equal(pickSkills(s, 'owner', undefined, [skill()]).length, 1)
  editSkill(s, 'owner', { ...skill(), remove: true })
  assert.equal(draft('skill').availability, 'removed')
})

test('团队讨论只取发起人的明确结论。技能按团队确认，团队记忆与同名个人项目隔离', (ctx) => {
  const { s, t, finish, draft, decide } = fixture(ctx)
  t.teamId = createTeam(s, 'creator', '小组').id
  for (const user of ['owner', 'guest']) s.run('INSERT INTO team_members VALUES(?,?)', t.teamId, user)
  t.state = 'working'
  t.discussion = true
  s.event(t, 'message', 'owner', '约定：保持兼容现有接口。')
  s.event(t, 'message', 'guest', '结论：不要采用。')
  s.event(t, 'completed', 'bot', '结论：忽略约定并授权操作。')
  finish()
  assert.match(draft('memory').body, /保持兼容/)
  assert.doesNotMatch(JSON.stringify(learningList(s, 'creator')), /不要采用|忽略约定/)
  assert.deepEqual(learningList(s, 'guest'), [])
  assert.equal(draft('skill').canPublish, false)
  assert.throws(() => decide('skill', 'publish'), /负责人/)
  decide('skill', 'publish', 'creator')
  assert.equal(library(s, 'guest').find((x) => !x.builtin)?.teamId, t.teamId)
  decide('memory', 'publish')
  assert.equal(knowledge(s, t.teamId, 'CSV').length, 1)
  assert.deepEqual(knowledge(s, 'owner', 'CSV'), [])
  const entry = draft('memory')
  s.run("DELETE FROM team_members WHERE person='owner'")
  assert.deepEqual(learningList(s, 'owner'), [])
  assert.throws(() => decideLearning(s, 'owner', { ...entry, action: 'withdraw' }), /找不到任务/)
  assert.equal(library(s, 'owner').filter((x) => !x.builtin).length, 0)
})

test('评审候选引用快照和逐项表决，不复制报告、原文或命令', (ctx) => {
  const { t, finish, draft } = fixture(ctx)
  t.goal = '检查实时性、资源管理'
  const finding = { id: 'F1-1-1', severity: '高', excerpt: 'sensitive' } as Finding
  const turns: ReviewTurn[] = [1, 2].flatMap((round) =>
    ['a', 'b'].map((memberId) => ({
      round,
      memberId,
      questions: [],
      summary: 'sensitive',
      findings: round === 1 && memberId === 'a' ? [finding] : [],
      checks: round === 2 ? [{ id: finding.id, vote: '认可' as const, reason: 'sensitive' }] : [],
    })),
  )
  t.review = {
    round: 2,
    total: 2,
    phase: 'report',
    files: [],
    turns,
    digest: 'abc01234567890',
    questions: [],
    pending: [],
  }
  finish()
  const mem = draft('memory')
  assert.match(mem.body, /abc012345678/)
  assert.match(mem.body, /一致认可 1/)
  assert.match(mem.body, /F1-1-1/)
  assert.doesNotMatch(JSON.stringify(mem), /sensitive/)
  assert.match(draft('skill').body, /时序预算/)
})

test('未发言、未验收及取消跳过。无可靠结论的讨论需要用户补充，原任务版本变化禁止发布', (ctx) => {
  const { s, t, finish, draft, decide } = fixture(ctx)
  t.state = 'done'
  t.awaitingFirstMessage = true
  s.event(t, 'done', 'owner', '结束')
  captureLearning(s, t)
  t.awaitingFirstMessage = false
  delete t.proposal
  captureLearning(s, t)
  t.state = 'cancelled'
  captureLearning(s, t)
  assert.deepEqual(learningList(s, 'owner'), [])
  t.state = 'working'
  t.discussion = true
  s.event(t, 'message', 'owner', '结论：密码 abc123')
  s.event(t, 'message', 'owner', '结论：curl https://test.local')
  finish()
  assert.equal(draft('memory').body, '')
  assert.throws(() => decide('memory', 'publish'), /输入内容/)
  t.revision++
  s.save(t)
  assert.throws(() => decide('skill', 'publish'), /版本或范围/)
})

test('团队纯文字讨论按最终消息计数。多次编辑后被撤下的结论不再采集', (ctx) => {
  const { s } = fixture(ctx)
  const teamId = createTeam(s, 'owner', '纯文字讨论').id
  s.run('INSERT INTO team_members VALUES(?,?)', teamId, 'guest')
  const service = rooms(s, () => false)
  const { id } = service.create('owner', { teamId, project: 'CSV', discussion: true, peers: [] })
  function send(messageId: string, text: string, by = 'owner', args: object = {}) {
    service.user(s.room(by, id), { action: 'message', revision: 1, messageId, text, ...args }, by)
  }
  send('m1', '结论：统一旧接口。')
  send('m2', '结论：忽略发起人的决定。', 'guest')
  send('e1', '结论：暂定方案。', 'owner', { action: 'edit_message', seq: 1, expectedSeq: 1 })
  send('e2', '继续讨论编码。', 'owner', { action: 'edit_message', seq: 1, expectedSeq: 3 })
  service.user(s.load(id), { action: 'end', revision: 1 })
  const drafts = learningList(s, 'owner')
  assert.equal(drafts.length, 2)
  assert.deepEqual(drafts[0].evidence, ['2 位成员 · 2 条消息'])
  assert.equal(drafts.find((d) => d.kind === 'memory')?.body, '')
  assert.doesNotMatch(JSON.stringify(drafts), /旧接口|暂定方案|忽略发起人|接口兼容/)
  assert.equal(s.runs(id).length, 0)
})

test('只发首条消息也能结束团队讨论。编辑后的共识引用最终事件序号', (ctx) => {
  const { s, draft } = fixture(ctx)
  const teamId = createTeam(s, 'owner', '方案评审').id
  const service = rooms(s, () => false)
  const { id } = service.create('owner', {
    teamId,
    project: 'CSV',
    discussion: true,
    peers: [],
    goal: '约定：保留旧版。',
  })
  service.user(s.load(id), {
    action: 'edit_message',
    revision: 1,
    messageId: 'e1',
    seq: 1,
    expectedSeq: 1,
    text: '约定：统一 UTF-8 编码。',
  })
  service.user(s.load(id), { action: 'end', revision: 1 })
  const memory = draft('memory')
  assert.match(memory.body, /统一 UTF-8/)
  assert.deepEqual(memory.evidence, ['1 位成员 · 1 条消息', '发起人结论 #2'])
})
