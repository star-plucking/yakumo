import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { hash, store } from '../apps/hub/src/store.ts'
import { saveBot } from '../apps/hub/src/bots.ts'
import { rooms } from '../apps/hub/src/rooms.ts'
import { generalRoom } from '../apps/hub/src/general.ts'
import { createTeam, sharesFor } from '../apps/hub/src/teams.ts'
import { serveMcp } from '../apps/node/src/mcp.ts'
import { management } from '../apps/node/src/tools.ts'
import type { Command, Device } from '../packages/protocol/index.ts'

const owner = 'author',
  guest = 'reader',
  project = 'test'
const work = {
  kind: 'task',
  dependsOn: [],
  goal: '检查输入校验',
  criteria: '给出证据',
  agent: 'codex',
  nodeId: 'node',
  workspaceId: 'w',
}
const priority = { kind: 'decision', dependsOn: [1, 2], goal: '先修什么？', options: ['输入', '错误'] }
const proposal = {
  goal: '排查并汇总',
  project,
  steps: [
    work,
    { ...work, agent: 'claude', goal: '检查错误处理' },
    priority,
    { ...work, dependsOn: [1, 2, 3], goal: '汇总两份报告，按决定列出优先级' },
  ],
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'yk-plan-'))
  let db = store(root),
    online = true
  let room = rooms(db, () => online)
  t.after(() => {
    db.db.close()
    rmSync(root, { recursive: true })
  })
  db.createUser(owner)
  db.createUser(guest)
  const d: Device = {
    id: 'node',
    name: 'dev',
    version: 1,
    online: true,
    enabled: true,
    teamSharing: true,
    manager: 'codex',
    chatFiles: true,
    workspaces: [{ id: 'w', alias: 'work', project, base: '' }],
    runtimes: [
      { kind: 'codex', version: '1', delivery: 'steer' },
      { kind: 'claude', version: '1', delivery: 'queue' },
    ],
  }
  db.run('INSERT INTO devices VALUES(?,?,?,?)', d.id, owner, randomUUID(), JSON.stringify(d))
  const general = generalRoom(db, owner)
  function mutate<T>(fn: () => T) {
    return db.transaction(() => {
      const result = fn()
      room.plans.advance()
      return result
    })
  }
  const plan = () => room.plans.list(owner)[0]
  const act = (action: string, params: object = {}, by = owner) =>
    mutate(() => room.plans.action(by, { id: plan()?.id, version: plan()?.version, action, ...params }))
  const create = (data: object = proposal) => act('create', { draftId: randomUUID(), ...data })
  const jobs = () =>
    db
      .all<Command>('SELECT command AS data FROM commands WHERE task<>? ORDER BY rowid', general.id)
      .filter((x) => x.type === 'run.start')
  const report = (cmd: Command, count = 1) => {
    mutate(() => {
      const task = db.load(cmd.taskId)
      const ids = Array.from(
        { length: count },
        (_, i) =>
          room.publish(task, cmd, {
            name: cmd.agent + i + '.txt',
            sha256: hash(cmd.runId + i),
            size: 1,
            kind: i === 0 ? 'patch' : 'file',
            base: '',
          }).id,
      )
      room.tool(d, cmd.commandId, 'submit_for_acceptance', {
        summary: cmd.agent + ' 已检查',
        artifacts: ids,
      })
      room.receipt(d, { id: randomUUID(), commandId: cmd.commandId, stage: 'completed', exitCode: 0 })
    })
  }
  const accept = (cmd: Command) =>
    mutate(() => {
      const task = db.load(cmd.taskId)
      room.user(task, { revision: task.revision, action: 'accept', artifacts: task.proposal!.artifacts })
    })
  const advance = () => mutate(() => {})
  const restart = () => {
    db.db.close()
    db = store(root)
    room = rooms(db, () => online)
    advance()
  }
  return {
    get db() {
      return db
    },
    get room() {
      return room
    },
    d,
    general,
    mutate,
    plan,
    act,
    create,
    jobs,
    report,
    accept,
    restart,
    advance,
    online: (value: boolean) => {
      online = value
      advance()
    },
  }
}

test('总聊 MCP 计划 · 并行、验收、暂停、待裁决重启恢复、重复提交和只读证据交接', async (t) => {
  const f = fixture(t)
  f.mutate(() =>
    f.room.user(f.general, {
      action: 'message',
      revision: 1,
      messageId: randomUUID(),
      text: '请为 test 项目拟计划，让 Codex 和 Claude Code 并行排查，等我选择优先级后再汇总。',
    }),
  )
  const [manager] = f.db.all<Command>('SELECT command AS data FROM commands')
  const input = new PassThrough(),
    output = new PassThrough()
  serveMcp(input, output, management, async (name, args) =>
    f.mutate(() => f.room.tool(f.d, manager.commandId, name, args)),
  )
  const call = async (name: string, args: object = {}) => {
    const response = once(output, 'data')
    input.write(
      JSON.stringify({ id: randomUUID(), method: 'tools/call', params: { name, arguments: args } }) +
        '\n',
    )
    const { result } = JSON.parse(String((await response)[0]))
    assert(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  assert.equal((await call('list_agents')).length, 2)
  const proposed = await call('propose_plan', proposal)
  assert.deepEqual(await call('propose_plan', proposal), proposed)
  assert.equal((await call('list_plans')).length, 1)
  assert.equal(f.plan().state, 'draft')
  assert.equal(f.jobs().length, 0)
  assert.deepEqual(f.room.plans.list(guest), [])
  assert.throws(() => f.act('approve', {}, guest), /找不到/)
  const v = f.plan().version
  f.act('approve')
  assert.throws(() => f.act('approve', { version: v }), /已更新/)
  assert.equal(f.jobs().length, 2)
  const [first, second] = f.jobs()
  f.restart()
  assert.equal(f.jobs().length, 2)
  f.report(first)
  f.report(second)
  f.accept(first)
  assert.equal(f.plan().steps[1].state, 'review')
  assert.equal(f.plan().steps[2].state, 'pending')
  f.act('pause')
  f.accept(second)
  f.restart()
  assert.equal(f.plan().state, 'paused')
  f.act('resume')
  assert.equal(f.plan().steps[2].state, 'decision')
  const room = f.db.load(f.general.id)
  for (let i = 0; i < 20; i++) f.db.event(room, 'message', owner, '之后的消息')
  for (let i = 0; i < 16; i++) f.room.create(owner, { ...work, goal: '', project })
  f.restart()
  const overview = await call('get_overview')
  assert.equal(overview.plans[0].next[0].state, 'decision')
  assert.equal(f.jobs().length, 2)
  assert.throws(() => f.act('answer', { step: 3, answer: '别的' }), /请从已有/)
  const confirm = { step: 3, answer: '输入', version: f.plan().version }
  f.act('answer', confirm)
  f.act('answer', confirm)
  assert.throws(() => f.act('answer', { ...confirm, answer: '错误' }), /已更新/)
  f.restart()
  assert.equal(f.jobs().length, 3)
  const final = f.jobs()[2]
  assert.deepEqual(final.inputs, [])
  assert.equal(final.attachments?.length, 2)
  assert(final.attachments?.every((x) => x.kind === 'file' && !x.inputs.length))
  assert.match(final.prompt, /输入/)
  assert.match(final.prompt, /claude 已检查/)
  assert.match(final.prompt, /codex 已检查/)
  f.report(final, 0)
  f.accept(final)
  assert.equal(f.plan().state, 'done')
  assert.equal(f.room.plans.overview(owner).length, 0)
  input.end()
  output.end()
})

test('计划草稿 · 拒绝空目标、越界依赖、环和跨项目执行，旧版本不能批准', (t) => {
  const f = fixture(t)
  for (const steps of [
    [{ ...work, goal: ' ' }],
    [{ ...work, dependsOn: [2] }],
    [
      { ...work, dependsOn: [2] },
      { ...work, dependsOn: [1] },
    ],
  ]) {
    assert.throws(() => f.create({ ...proposal, steps }))
  }
  assert.throws(() => f.create({ ...proposal, project: 'other' }))
  assert.equal(f.jobs().length, 0)
  assert.equal(f.room.plans.list(owner).length, 0)
  f.create()
  const version = f.plan().version
  f.act('edit', { project, goal: '更新后目标', steps: [work] })
  assert.throws(() => f.act('approve', { version }), /已更新/)
  f.online(false)
  f.act('approve')
  assert.equal(f.jobs().length, 0)
  f.online(true)
  f.advance()
  assert.equal(f.jobs().length, 1)
  assert.match(f.jobs()[0].prompt, /更新后目标/)
})

test('计划核对 · 失败或未知状态不会重跑或误派下游', (t) => {
  const f = fixture(t)
  f.create()
  f.act('approve')
  for (const [i, cmd] of f.jobs().entries())
    f.mutate(() =>
      f.room.receipt(f.d, {
        id: randomUUID(),
        commandId: cmd.commandId,
        stage: i ? 'unknown' : 'failed',
      }),
    )
  f.restart()
  assert.deepEqual(
    f.plan().steps.map((x) => x.state),
    ['blocked', 'blocked', 'pending', 'pending'],
  )
  f.act('recheck', { step: 1 })
  f.act('recheck', { step: 2 })
  assert.equal(f.jobs().length, 2)
  assert.equal(f.plan().steps[1].state, 'blocked')
  f.act('cancel')
  f.restart()
  assert.equal(f.jobs().length, 2)
})

test('计划权限 · 设备版本失效或撤回后发布的新共享不能继承旧批准', (t) => {
  const f = fixture(t)
  f.create({ project, goal: '检查', steps: [work] })
  f.d.version++
  f.db.run('UPDATE devices SET data=? WHERE id=?', JSON.stringify(f.d), f.d.id)
  f.act('approve')
  assert.equal(f.plan().steps[0].state, 'blocked')
  const { id: teamId } = createTeam(f.db, owner, '开发')
  f.db.run('INSERT INTO team_members VALUES(?,?)', teamId, guest)
  function share() {
    const [x] = sharesFor(
      f.db,
      owner,
      teamId,
      { workspaceId: 'w', project, mode: 'work', agents: ['codex'] },
      f.d,
    )
    f.db.run(
      'INSERT INTO team_shares VALUES(?,?,?,?,?,?,?,?,?)',
      x.id,
      teamId,
      x.owner,
      x.nodeId,
      x.workspaceId,
      x.agent,
      x.project,
      JSON.stringify(x),
      '',
    )
    return x.id
  }
  const shareId = share()
  f.create({ teamId, project, goal: '检查', steps: [{ ...work, shareId }] })
  assert.deepEqual(f.room.plans.list(guest), [])
  f.db.run('DELETE FROM team_shares WHERE id=?', shareId)
  share()
  f.act('approve')
  f.act('recheck', { step: 1 })
  assert.equal(f.plan().steps[0].state, 'blocked')
  assert.equal(f.jobs().length, 0)
  f.db.run('DELETE FROM team_members WHERE team=? AND person=?', teamId, owner)
  f.advance()
  assert.equal(f.room.plans.list(owner).length, 1)
})

test('计划交接 · 超过 8 份附件时，保留上游任务和验收记录', (t) => {
  const f = fixture(t)
  f.create({ project, goal: '合并', steps: [work, { ...work, dependsOn: [1], goal: '汇总' }] })
  f.act('approve')
  const first = f.jobs()[0]
  f.report(first, 9)
  f.accept(first)
  const [upstream, downstream] = f.plan().steps
  assert.equal(upstream.taskId, first.taskId)
  assert.equal(upstream.evidence?.length, 9)
  assert.equal(downstream.state, 'blocked')
  assert.match(downstream.note!, /超过 8/)
  assert.equal(f.jobs().length, 1)
})

test('计划交接 · 已验收附件哈希变化时不派发', (t) => {
  const f = fixture(t)
  f.create({ project, goal: '合并', steps: [work, { ...work, dependsOn: [1], goal: '汇总' }] })
  f.act('approve')
  const first = f.jobs()[0]
  f.report(first)
  f.online(false)
  f.accept(first)
  const task = f.db.load(first.taskId)
  task.artifacts[0].sha256 = hash('modified')
  f.db.save(task)
  f.online(true)
  assert.equal(f.plan().steps[1].state, 'blocked')
  assert.match(f.plan().steps[1].note!, /已变化/)
  assert.equal(f.jobs().length, 1)
})

test('计划恢复 · 派发事务回滚无孤立命令，任务改版重新验收后仅人工核对继续', (t) => {
  const f = fixture(t)
  f.create({ project, goal: '检查', steps: [work, { ...work, dependsOn: [1], goal: '汇总' }] })
  assert.throws(
    () =>
      f.db.transaction(() => {
        const { id, version } = f.plan()
        f.room.plans.action(owner, { id, version, action: 'approve' })
        f.room.plans.advance()
        throw new Error('模拟提交前退出')
      }),
    /模拟提交前退出/,
  )
  f.restart()
  assert.equal(f.plan().state, 'draft')
  assert.equal(f.jobs().length, 0)
  f.act('approve')
  const first = f.jobs()[0]
  f.report(first, 0)
  f.mutate(() =>
    f.room.user(f.db.load(first.taskId), { action: 'return', revision: 1, text: '请补充测试' }),
  )
  const updated = f.jobs()[1]
  assert.equal(updated.taskId, first.taskId)
  f.report(updated, 0)
  f.accept(updated)
  f.restart()
  assert.equal(f.plan().steps[0].state, 'blocked')
  assert.equal(f.jobs().length, 2)
  f.act('recheck', { step: 1 })
  f.restart()
  assert.equal(f.plan().steps[0].taskRevision, 2)
  assert.equal(f.jobs().length, 3)
  assert.notEqual(f.jobs()[2].taskId, first.taskId)
})

test('计划角色 · Claude 固定角色不可借用其他运行端，职责变更需要新批准', (t) => {
  const f = fixture(t)
  f.d.multiAgent = true
  f.d.identities = true
  f.db.run('UPDATE devices SET data=? WHERE id=?', JSON.stringify(f.d), f.d.id)
  const bot = { name: '检查员', agent: 'claude', duty: '查阅报告', nodeId: 'node', workspaceId: 'w' }
  const { id: botId } = saveBot(f.db, owner, [f.d], bot)
  const goal = '角色检查'
  assert.throws(() => f.create({ project, goal, steps: [{ ...work, botId }] }), /运行端/)
  const data = { project, goal, steps: [{ ...work, agent: 'claude', botId }] }
  f.create(data)
  saveBot(f.db, owner, [f.d], { ...bot, id: botId, duty: '更新报告' })
  f.act('approve')
  assert.equal(f.plan().steps[0].state, 'blocked')
  assert.equal(f.jobs().length, 0)
  f.create(data)
  f.act('approve')
  assert.equal(f.jobs()[0].bot?.id, botId)
  assert.equal(f.jobs()[0].agent, 'claude')
})

test('计划裁决 · 只依赖裁决时交接其上游结果，重复引用去重，普通任务不向上追溯', (t) => {
  const f = fixture(t)
  f.create({
    ...proposal,
    steps: [
      ...proposal.steps.slice(0, 3),
      { ...work, goal: '按裁决汇总', dependsOn: [3] },
      { ...priority, goal: '确认汇总方式', dependsOn: [3], options: [] },
      { ...work, goal: '嵌套裁决和直接引用', dependsOn: [1, 5] },
      { ...work, goal: '只看汇总', dependsOn: [4] },
    ],
  })
  f.act('approve')
  for (const cmd of f.jobs()) {
    f.report(cmd)
    f.accept(cmd)
  }
  f.act('answer', { step: 3, answer: '错误' })
  const integrated = f.jobs()[2]
  assert.equal(integrated.attachments?.length, 2)
  assert.match(integrated.prompt, /codex 已检查/)
  assert.match(integrated.prompt, /claude 已检查/)
  assert.match(integrated.prompt, /错误/)
  f.act('answer', { step: 5, answer: '列表' })
  const nested = f.jobs()[3]
  assert.equal(nested.attachments?.length, 2)
  assert.equal(nested.prompt.match(/codex 已检查/g)?.length, 1)
  assert.match(nested.prompt, /列表/)
  f.report(integrated, 0)
  f.accept(integrated)
  const last = f.jobs()[4]
  assert.equal(last.attachments, undefined)
  assert.doesNotMatch(last.prompt, /claude 已检查|错误/)
})
