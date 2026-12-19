import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { setDefaultCACertificates } from 'node:tls'
import { store } from '../../apps/hub/src/store.ts'
import { build } from '../../apps/hub/src/server.ts'
import { saveConfig, startNode, type Driver } from '../../apps/node/src/client.ts'
import type { Room, Team, Member } from '../../packages/protocol/index.ts'

test('同一电脑、同一目录的 Codex 固定角色、独立会话与并行分身', { timeout: 45000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sc-multi-')),
    tls = join(root, 'tls'),
    src = join(root, 'project'),
    nodeDir = join(root, 'node')
  mkdirSync(nodeDir)
  execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
  setDefaultCACertificates([readFileSync(join(tls, 'cert.pem'), 'utf8')])
  const base = execFileSync('scripts/sample.sh', [src], { encoding: 'utf8' }).trim()
  const db = store(root)
  function account(name: string) {
    db.createUser(name, 'fixture')
    return 'collab=' + db.login(name, 'fixture')
  }
  const own = account('one'),
    other = account('two')
  db.db.close()
  const app = await build(root, tls)
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  async function api(path: string, body?: object, who = own, status = 200) {
    const r = await fetch(url + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie: who, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = (await r.json()) as any
    assert.equal(r.status, status, path + ' ' + JSON.stringify(data.error))
    return data
  }
  const pair = await api('pair', { name: 'station', ...(await api('pairs', {})) })
  const project = 'Demo'
  const target = { project, nodeId: pair.id, workspaceId: 'ws', agent: 'codex' }
  saveConfig(nodeDir, {
    ...pair,
    url,
    enabled: true,
    agents: ['codex'],
    workspaces: [{ id: 'ws', alias: 'repo', project, base, path: src }],
  })
  const calls: { thread: string; member: Member; cwd: string; text: string }[] = []
  const forks = [
    { name: '查接口', goal: '分工 A' },
    { name: '查边界', goal: '分工 B' },
  ]
  let active = 0,
    max = 0
  const driver: Driver = async (_kind, cwd, tools, call, hook, resume) => {
    const thread = resume || randomUUID()
    const exit = Promise.withResolvers<{ code: number; signal: null }>()
    const status = { code: 0, signal: null }
    return {
      nativeId: thread,
      access: { requested: 'full', verification: 'requested', source: 'test' },
      pid: undefined,
      canSteer: false,
      steer: async () => {},
      exited: exit.promise,
      interrupt: async () => {},
      close: async () => {
        exit.resolve(status)
        return status
      },
      send: async (text) => {
        hook?.('turn/start')
        const { me } = (await call('get_task', {})) as { me: Member }
        calls.push({ thread, cwd, member: me, text })
        if (me.bot) assert.ok(text.includes(me.bot.duty))
        if (me.role === 'worker') {
          assert.ok(!tools.some((t) => t.name === 'fork_codex'))
          active++
          max = Math.max(max, active)
          await delay(180)
          active--
          await call('submit_result', { summary: me.bot?.name + ' OK', outputs: [] })
        } else if (me.role === 'lead' && text.endsWith('MODEL_FORK\n验收条件：')) {
          assert.ok(tools.some((t) => t.name === 'fork_codex'))
          await call('fork_codex', { forks })
        } else if (me.role === 'lead' && text.includes('本组分身已完成')) {
          assert.ok(text.includes('查接口 OK') && text.includes('查边界 OK'))
          await call('submit_for_acceptance', { summary: 'two done', artifacts: [] })
        }
        return 'complete'
      },
    }
  }
  let node = startNode(nodeDir, driver)
  t.after(async () => {
    await node.close()
    await app.close()
    rmSync(root, { recursive: true })
  })
  const wait = async (f: () => Promise<boolean>) => {
    for (let i = 0; i < 240; i++) {
      if (await f()) return
      await delay(35)
    }
    assert.fail('timeout')
  }
  await wait(async () => node.ready)
  const role = async (name: string, duty: string) =>
    (await api('bots', { ...target, name, duty })).id as string
  const x = await role('研发', '关注实现'),
    y = await role('评审', '审核接口')
  assert.notEqual(x, y)
  await api('bots', { ...target, name: '研发', duty: 'duplicate' }, own, 409)
  await api('bots', { id: x, name: '不允许', duty: 'x' }, other, 404)
  await api('bots', { ...target, name: '不允许', duty: 'x' }, other, 403)
  const peers = [
    { ...target, botId: x },
    { ...target, botId: y },
  ]
  const create = { discussion: true, project, peers, goal: '讨论' }
  const untilDone = async (id: string, count: number) => {
    let latest: Room
    await wait(async () => {
      latest = await api('tasks/' + id)
      for (const r of latest.runs) assert.notEqual(r.stage, 'failed', r.reason)
      return (
        latest.runs.length >= count &&
        latest.runs.every((r) => r.stage === 'completed' || r.stage === 'stopped')
      )
    })
    return latest!
  }
  const action = (id: string, body: object, who = own) =>
    api('tasks/' + id + '/actions', { revision: 1, messageId: randomUUID(), ...body }, who)
  await api('tasks', { ...create, peers: [peers[0], peers[0]] }, own, 400)
  const first = await api('tasks', create)
  const d = await untilDone(first.id, 2)
  assert.equal(new Set(calls.map((c) => c.thread)).size, 2)
  assert.deepEqual(
    d.task.members.map((m) => m.bot?.id),
    [x, y],
  )
  const thread = calls.find((c) => c.member.bot?.id === x)!.thread
  await api('bots', { id: x, name: '开发', duty: '修订后的职责' })
  await node.close()
  node = startNode(nodeDir, driver)
  await wait(async () => node.ready)
  await action(first.id, { action: 'message', text: '只问研发', target: d.task.members[0].id })
  await untilDone(first.id, 3)
  assert.equal(calls.length, 3)
  assert.equal(calls[2].thread, thread)
  const second = await api('tasks', create)
  const fresh = await untilDone(second.id, 2)
  assert.equal(fresh.task.members[0].bot?.name, '开发')
  assert.notEqual(fresh.task.members[0].id, d.task.members[0].id)
  assert.equal(calls.filter((c) => c.thread === thread).length, 2)
  const direct = await api('tasks', { ...create, peers: [peers[0]], direct: true })
  const solo = await untilDone(direct.id, 1)
  assert.equal(solo.task.members.length, 1)
  await action(direct.id, {
    ...target,
    action: 'add_peer',
    fork: { name: '临时评审', goal: '一次核对' },
  })
  const group = await untilDone(direct.id, 2)
  assert.equal(group.task.members[1].bot?.temporary, true)
  assert.equal((await api('home')).bots.length, 2)
  await action(direct.id, { action: 'end' })
  const temp = await api('tasks', {
    ...create,
    peers: [target, ...forks.map((fork) => ({ ...target, fork }))],
  })
  const tempRoom = await untilDone(temp.id, 3)
  assert.equal(tempRoom.task.members.filter((m) => m.bot?.temporary).length, 2)
  for (const id of [first.id, second.id, temp.id]) await action(id, { action: 'end' })
  await api('tasks', { ...target, goal: '重复', forks: [forks[0], forks[0]] }, own, 409)
  for (const goal of ['USER_FORK', 'MODEL_FORK']) {
    max = 0
    const { id } = await api('tasks', {
      ...target,
      botId: x,
      goal,
      forks: goal === 'USER_FORK' ? forks : undefined,
    })
    const r = await untilDone(id, 4)
    assert.equal(r.task.state, 'review')
    assert.equal(r.task.assignments.length, 2)
    assert.equal(r.task.members.length, 3)
    const workers = calls.filter(
      (c) => c.member.role === 'worker' && r.task.members.some((m) => m.id === c.member.id),
    )
    assert.equal(new Set(workers.map((w) => w.cwd)).size, 2)
    assert.ok(workers.every((w) => w.cwd !== src && w.member.bot?.temporary))
    assert.equal(max, 2)
    assert.equal(r.runs.filter((run) => run.memberId === r.task.members[0].id).length, 2)
    await action(id, { action: 'accept', artifacts: [] })
    await untilDone(id, 7)
  }
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: src, encoding: 'utf8' }), '')
  const teamId = (await api('teams', { name: '开发' })).id
  await api('teams/join', await api('teams/invite', { teamId }), other)
  const share = { ...target, teamId, mode: 'work', agents: ['codex', 'bot:' + x, 'bot:' + y] }
  await api('teams/share', share)
  const roster = async () => ((await api('home', undefined, other)).teams[0] as Team).targets
  const list = await roster()
  assert.equal(list.length, 3)
  assert.deepEqual(
    list.map((r) => r.botId),
    [undefined, x, y],
  )
  await api('bots', { id: x, remove: true }, own, 409)
  const shared = await api('tasks', { ...create, teamId, peers: list }, other)
  await untilDone(shared.id, 3)
  await api(
    'tasks/' + shared.id + '/actions',
    { revision: 1, action: 'add_peer', ...list[1], fork: forks[0] },
    own,
    403,
  )
  await action(shared.id, { action: 'end' }, other)
  await api('tasks', { ...list[1], goal: 'not permitted', forks }, other, 403)
  await api('teams/unshare', list[1])
  await api('teams/share', { ...share, agents: ['bot:' + x], allowForks: true })
  const grant = (await roster()).find((r) => r.botId === x)!
  const yes = await api('tasks', { ...grant, goal: 'consent', forks }, other)
  const result = await untilDone(yes.id, 4)
  assert.equal(result.task.state, 'review')
  await action(yes.id, { action: 'accept', artifacts: [] }, other)
  await untilDone(yes.id, 7)
  await api('teams/unshare', grant)
  await api('bots', { id: x, remove: true })
  assert.equal((await api('home')).bots.length, 1)
  assert.equal((await api('tasks/' + first.id)).task.members[0].bot.name, '研发')
})
