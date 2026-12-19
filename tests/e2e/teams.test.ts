import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setDefaultCACertificates } from 'node:tls'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { store } from '../../apps/hub/src/store.ts'
import { build } from '../../apps/hub/src/server.ts'
import { saveConfig, startNode, type Driver } from '../../apps/node/src/client.ts'
import { localCall } from '../../apps/node/src/ipc.ts'
import type { Room, Team, TeamTarget } from '../../packages/protocol/index.ts'

test('扁平团队 · 免密邀请、跨账号选主机、讨论与派工、重连和撤回', { timeout: 45000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'collab-team-'))
  const tls = join(root, 'tls')
  execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
  setDefaultCACertificates([readFileSync(join(tls, 'cert.pem'), 'utf8')])
  const db = store(root)
  function account(name: string) {
    db.createUser(name, 'fixture')
    return 'collab=' + db.login(name, 'fixture')
  }
  const alice = account('Alice'),
    other = account('Other')
  db.db.close()
  let app = await build(root, tls)
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const nodes = new Map<string, ReturnType<typeof startNode>>()
  t.after(async () => {
    for (const n of nodes.values()) await n.close()
    await app.close()
    rmSync(root, { recursive: true })
  })
  async function request(cookie: string, path: string, body?: object) {
    return fetch(url + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }
  async function api(cookie: string, path: string, body?: object, status = 200) {
    const res = await request(cookie, path, body)
    const data = (await res.json()) as any
    assert.equal(res.status, status, path + ' ' + JSON.stringify(data).slice(0, 220))
    return data
  }
  async function until(test: () => Promise<boolean>) {
    for (let i = 0; i < 180; i++) {
      if (await test()) return
      await delay(40)
    }
    assert.fail('等待团队状态超时')
  }
  const home = (cookie: string) => api(cookie, '/home')
  const teamId = (await api(alice, '/teams', { name: '研发组' })).id
  const team = async (cookie = alice): Promise<Team> =>
    (await home(cookie)).teams.find((team: Team) => team.id === teamId)
  const invite = () => api(alice, '/teams/invite', { teamId })
  const ticket = await invite()
  assert.equal((await api('', '/teams/ticket', ticket)).name, '研发组')
  await api('', '/teams/join', { ...ticket, name: 'Alice' }, 409)
  const signup = await request('', '/teams/join', { ...ticket, name: '小桥' })
  assert.equal(signup.status, 200)
  assert.equal(((await signup.json()) as any).owner, '小桥')
  const setCookie = signup.headers.get('set-cookie')!
  assert.match(setCookie, /Max-Age=7776000/)
  const bob = setCookie.split(';')[0]
  await api('', '/teams/join', { ...ticket, name: '重放' }, 403)
  await api('', '/login', { name: '重放', password: 'anything' }, 401)
  assert.deepEqual((await team(bob)).people, ['Alice', '小桥'])
  assert.deepEqual((await home(other)).teams, [])
  await api(other, '/teams/invite', { teamId }, 403)
  await api('', '/login', { name: '小桥', password: '小桥' }, 401)
  const privateLabel = 'PRIVATE_NOTE'
  const project = '通信库_LQR'
  const calls: { agent: string; text: string }[] = []
  let delegated: string | undefined
  const driver: Driver = async (kind, cwd, tools, call, hook) => {
    const status = { code: 0, signal: null }
    const exited = Promise.withResolvers<typeof status>()
    const stopped = Promise.withResolvers<string>()
    return {
      pid: undefined,
      nativeId: randomUUID(),
      access: { requested: 'full', verification: 'requested', source: 'fixture' },
      canSteer: false,
      steer: async () => {},
      interrupt: async () => stopped.resolve('cancelled'),
      close: async () => {
        exited.resolve(status)
        return status
      },
      exited: exited.promise,
      send: async (text) => {
        calls.push({ agent: kind, text })
        hook?.('turn/start')
        if (text.endsWith('MANAGER')) {
          const options = (await call('list_agents', {})) as TeamTarget[]
          const choice = options.find(
            (x) => x.teamId === teamId && x.owner === '小桥' && x.mode === 'work',
          )!
          assert.ok(choice)
          const result = (await call('create_task', { ...choice, goal: 'SUPERVISED' })) as { id: string }
          delegated = result.id
        } else if (text.endsWith('WORKER\n验收条件：')) {
          await call('submit_result', { summary: 'verified', outputs: [] })
        } else if (text.endsWith('MEMORY')) {
          const n = await call('read_project_memory', {})
          assert.doesNotMatch(JSON.stringify(n), /PRIVATE/)
          assert.match(JSON.stringify(n), /PUBLIC/)
        } else if (text.endsWith('HOLD_OPEN\n验收条件：')) return stopped.promise
        return 'received by ' + kind
      },
    }
  }
  async function add(person: string, key: string) {
    const pair = await api(person, '/pair', { name: '同名主机', ...(await api(person, '/pairs', {})) })
    const dir = join(root, key)
    mkdirSync(dir)
    writeFileSync(join(dir, 'MEMORY.md'), 'PRIVATE_FILE')
    const workspaces = [
      {
        id: key,
        project: key === 'a' ? project : '本机不同项目名',
        alias: '本人目录',
        path: dir,
        base: '',
      },
    ]
    saveConfig(dir, {
      ...pair,
      url,
      enabled: true,
      manager: key === 'a' ? 'dsh' : undefined,
      agents: ['codex', 'dsh', 'claude'],
      workspaces,
    })
    nodes.set(key, startNode(dir, driver))
    return { nodeId: pair.id, workspaceId: key }
  }
  const a = await add(alice, 'a'),
    b = await add(bob, 'b')
  const ready = async () => until(async () => [...nodes.values()].every((x) => x.ready))
  await ready()
  const browserLink = async () => {
    const r = (await localCall(join(root, 'b'), { op: 'login' })) as { url: string }
    assert.ok(r.url.startsWith(url + '/#device-login/'))
    return { code: r.url.split('/').at(-1)! }
  }
  await assert.rejects(localCall(join(root, 'a'), { op: 'login' }), /昵称账号/)
  const prior = await browserLink()
  const newer = await browserLink()
  await api('', '/device-login', prior, 403)
  await api(alice, '/device-login', newer, 409)
  const linked = await request('', '/device-login', newer)
  assert.equal(linked.status, 200)
  const signedIn = linked.headers.get('set-cookie')!.split(';')[0]
  assert.equal((await home(signedIn)).owner, '小桥')
  await api('', '/device-login', newer, 403)
  await api(signedIn, '/logout', {})
  await api(signedIn, '/home', undefined, 401)
  assert.equal((await team()).targets.length, 0)
  const share = { teamId, mode: 'work', agents: ['codex'], project, ...b }
  await api(alice, '/teams/share', share, 403)
  await api(bob, '/teams/share', { ...share, agents: ['action'] }, 403)
  await api(bob, '/teams/share', share)
  await api(bob, '/teams/share', share, 409)
  await api(bob, '/teams/share', { ...share, agents: ['dsh'], mode: 'peer' })
  await api(alice, '/teams/share', { ...share, ...a, project: project.toLowerCase() })
  assert.deepEqual((await team()).projects, [project])
  const roster = (await team()).targets
  assert.equal(roster.length, 3)
  assert.ok(!JSON.stringify(roster).includes(root))
  assert.ok(!JSON.stringify(roster).includes('本机不同项目名'))
  const [remote, peer, own] = roster
  assert.deepEqual(
    roster.map((x) => x.owner),
    ['小桥', '小桥', 'Alice'],
  )
  assert.ok((await home(alice)).devices.every((d: any) => d.id !== b.nodeId))
  const create = { ...remote, goal: 'DIRECT' }
  const read = (id: string, cookie = alice): Promise<Room> => api(cookie, '/tasks/' + id)
  async function finish(id: string) {
    await until(async () => {
      const r = await read(id)
      for (const run of r.runs) assert.notEqual(run.stage, 'failed', run.reason)
      return !!r.runs.length && r.runs.every((run) => ['completed', 'stopped'].includes(run.stage))
    })
  }
  const action = (id: string, body: object, cookie = alice, status = 200) =>
    api(cookie, '/tasks/' + id + '/actions', { revision: 1, messageId: randomUUID(), ...body }, status)
  await api(other, '/tasks', create, 403)
  await api(alice, '/tasks', { ...create, agent: 'claude' }, 403)
  await api(alice, '/tasks', { ...create, teamId: undefined }, 403)
  await api(alice, '/tasks', { ...create, project: '另一个项目' }, 403)
  await api(alice, '/tasks', { ...create, agent: 'action' }, 403)
  await api(alice, '/tasks', { ...peer, goal: 'FORBIDDEN' }, 403)
  await api(alice, '/knowledge', { project, label: 'note', scope: 'project', value: privateLabel })
  await api(bob, '/knowledge', {
    project,
    owner: teamId,
    label: 'note',
    scope: 'project',
    value: 'PUBLIC',
  })
  await api(
    other,
    '/knowledge?owner=' + teamId + '&project=' + encodeURIComponent(project),
    undefined,
    403,
  )
  const discussion = (
    await api(bob, '/tasks', { teamId, project, goal: 'MEMORY', discussion: true, peers: [peer, own] })
  ).id
  await finish(discussion)
  assert.equal((await read(discussion)).task.owner, '小桥')
  assert.ok(calls.every((x) => !x.text.includes('PRIVATE') && x.text.includes('PUBLIC')))
  await api(other, '/tasks/' + discussion, undefined, 404)
  await action(discussion, { action: 'message', text: 'MEMORY' })
  await finish(discussion)
  assert.equal(calls.length, 4)
  const mention = {
    action: 'message',
    messageId: randomUUID(),
    target: 'share:' + remote.shareId,
    text: 'MEMORY',
  }
  await action(discussion, mention)
  await action(discussion, mention)
  await finish(discussion)
  assert.equal(calls.length, 5)
  assert.equal((await read(discussion)).task.members.length, 3)
  await action(discussion, { ...mention, messageId: randomUUID(), target: 'share:missing' }, alice, 403)
  await action(discussion, { action: 'end' }, bob)
  const privateTask = await api(alice, '/tasks', { ...a, project, agent: 'codex', goal: 'PRIVATE' })
  await finish(privateTask.id)
  await api(bob, '/tasks/' + privateTask.id, undefined, 404)
  assert.ok(calls.at(-1)?.text.includes(privateLabel))
  const first = (await api(alice, '/tasks', create)).id
  await finish(first)
  assert.equal((await read(first, bob)).task.members[0].sponsor, '小桥')
  await action(first, { action: 'delegate_team', ...own, goal: 'WORKER' })
  await finish(first)
  assert.equal((await read(first)).task.assignments[0].result, 'verified')
  await action(first, { action: 'bring', ...b, allowDelegate: true, agent: 'dsh' }, bob, 409)
  await api(alice, '/tasks/' + first + '/people', { person: 'Other', scope: 'project' }, 403)
  const general = (await home(alice)).generalId
  await action(general, { action: 'message', text: 'MANAGER' })
  await finish(general)
  assert.ok(delegated)
  await finish(delegated)
  assert.equal((await read(delegated)).task.members[0].nodeId, b.nodeId)
  assert.ok(!(await home(bob)).tasks.some((x: any) => x.id === general))

  await localCall(join(root, 'b'), { op: 'pause' })
  await until(async () => !!(await team()).targets[0].blocked)
  await api(alice, '/tasks', create, 403)
  await localCall(join(root, 'b'), { op: 'resume' })
  await until(async () => !(await team()).targets[0].blocked)
  for (const n of nodes.values()) await n.close()
  nodes.clear()
  await app.close()
  app = await build(root, tls)
  await app.listen({ host: '127.0.0.1', port: Number(new URL(url).port) })
  assert.equal((await team(bob)).targets[0].blocked, '离线')
  for (const key of ['a', 'b']) nodes.set(key, startNode(join(root, key), driver))
  await ready()
  const next = (await api(alice, '/tasks', { ...create, goal: 'HOLD_OPEN' })).id
  await until(async () => (await read(next)).runs.some((run) => run.stage === 'accepted'))
  await api(alice, '/teams/unshare', remote, 403)
  await api(bob, '/teams/unshare', remote)
  await until(async () => (await read(next)).runs.every((run) => run.stage === 'stopped'))
  assert.equal((await read(next)).task.state, 'waiting')
  await action(next, { action: 'handoff', ...own })
  await finish(next)
  assert.equal((await read(next)).task.members[0].sponsor, 'Alice')
  await api(bob, '/teams/share', share)
  await api(alice, '/tasks', create, 403)
  assert.notEqual((await team()).targets.at(-1)!.shareId, remote.shareId)
  const existing = await invite()
  await api(other, '/teams/join', existing)
  const fresh = (await team(other)).targets.at(-1)!
  const fromThird = (await api(other, '/tasks', { ...fresh, goal: 'BY_THIRD' })).id
  await finish(fromThird)
  await api(bob, '/teams/remove', { teamId, person: 'Other' }, 403)
  await api(alice, '/teams/remove', { teamId, person: 'Other' })
  await api(other, '/tasks/' + fromThird, undefined, 404)
  await api(other, '/tasks', { ...fresh, goal: 'NO' }, 403)
  await until(async () => (await read(fromThird)).task.state === 'cancelled')
  await api(bob, '/teams/remove', { teamId, person: '小桥' })
  assert.deepEqual((await home(bob)).teams, [])
  assert.equal((await team()).targets.length, 1)
  await api(bob, '/tasks/' + discussion, undefined, 404)
  assert.equal((await read(privateTask.id)).task.members[0].binding, undefined)
  const expired = await browserLink()
  await api(bob, '/devices/' + b.nodeId + '/revoke', {})
  await api('', '/device-login', expired, 403)
})
