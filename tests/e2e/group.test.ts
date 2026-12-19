import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setDefaultCACertificates } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { store } from '../../apps/hub/src/store.ts'
import { build } from '../../apps/hub/src/server.ts'
import { saveConfig, startNode, type Driver } from '../../apps/node/src/client.ts'
import type { Room, GroupRequest, Agent, TeamTarget } from '../../packages/protocol/index.ts'

test('群聊 · 多选、真人未读、所有人、自动选人、同项目邀请与过期判断', { timeout: 45000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'collab-group-')),
    tls = join(root, 'tls')
  execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
  setDefaultCACertificates([readFileSync(join(tls, 'cert.pem'), 'utf8')])
  const db = store(root)
  const users = ['host', 'provider', 'guest', 'outside']
  const tokens = new Map(
    users.map((name) => {
      db.createUser(name, 'fixture')
      return [name, 'collab=' + db.login(name, 'fixture')]
    }),
  )
  db.run("INSERT INTO memories VALUES('provider','private','NOT_IN_GROUP',1)")
  db.db.close()
  const app = await build(root, tls)
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const nodes: ReturnType<typeof startNode>[] = []
  t.after(async () => {
    for (const n of nodes) await n.close()
    await app.close()
    rmSync(root, { recursive: true })
  })
  async function api(user: string, path: string, body?: object, status = 200) {
    const r = await fetch(url + '/api/' + path, {
      headers: { cookie: tokens.get(user)!, 'content-type': 'application/json' },
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
    })
    const v = (await r.json()) as any
    assert.equal(r.status, status, path + ' ' + JSON.stringify(v.error))
    return v
  }
  async function until(f: () => Promise<boolean>) {
    for (let i = 0; i < 200; i++) {
      if (await f()) return
      await delay(25)
    }
    assert.fail('等待群聊状态超时')
  }
  const routes: GroupRequest[] = [],
    messages: string[] = []
  const blocker = Promise.withResolvers<void>()
  const route = async (request: GroupRequest) => {
    routes.push(request)
    const { text } = request.current
    const candidate = request.candidates.find((x) => x.agent === 'claude')
    if (text === 'wait') await blocker.promise
    if (text === 'invalid') return { picks: [999], note: '不合法' }
    if (text === 'silence') return { picks: [], note: '无需回复' }
    if (text === 'both') return { picks: [1, 2, 2], note: '开发与测试核对' }
    assert.ok(candidate)
    return { picks: [candidate.number], note: '由文档成员处理' }
  }
  const driver: Driver = async (kind, _cwd, _tools, _call, hook) => {
    const closed = Promise.withResolvers<{ code: number; signal: null }>()
    return {
      nativeId: randomUUID(),
      pid: undefined,
      access: { requested: 'full', verification: 'requested', source: 'fixture' },
      steer: async () => {},
      canSteer: false,
      interrupt: async () => {},
      close: async () => {
        const status = { code: 0, signal: null }
        closed.resolve(status)
        return status
      },
      exited: closed.promise,
      send: async (text) => {
        messages.push(kind + ' ' + text.split('本次讨论：').at(-1))
        hook?.('turn/start')
        return 'Reply to ' + kind
      },
    }
  }
  const teamId = (await api('host', 'teams', { name: 'demo' })).id
  for (const user of ['provider', 'guest'])
    await api(user, 'teams/join', await api('host', 'teams/invite', { teamId }))
  const project = 'Example'
  async function connect(user: string, agents: Agent[]) {
    const dir = join(root, user)
    mkdirSync(dir)
    const pair = await api(user, 'pair', { ...(await api(user, 'pairs', {})), name: user + '-host' })
    saveConfig(dir, {
      ...pair,
      url,
      enabled: true,
      agents,
      manager: user === 'provider' ? 'dsh' : undefined,
      workspaces: [{ id: 'w', alias: 'repo', project, path: dir, base: '' }],
    })
    const n = startNode(dir, driver, route)
    nodes.push(n)
    await until(async () => n.ready)
    return { nodeId: pair.id, workspaceId: 'w', teamId, project, mode: 'peer' }
  }
  const a = await connect('host', ['codex', 'zcode'])
  const b = await connect('provider', ['dsh', 'claude', 'antigravity'])
  await api('host', 'teams/share', { ...a, agents: ['codex', 'zcode'] })
  await api('provider', 'teams/share', { ...b, agents: ['claude'] })
  await api('provider', 'teams/share', { ...b, agents: ['antigravity'], project: 'other' })
  const [one, two, third, unrelated]: TeamTarget[] = (await api('host', 'home')).teams[0].targets
  const { id } = await api('host', 'tasks', {
    discussion: true,
    project,
    teamId,
    peers: [one, two],
    goal: '讨论',
  })
  const get = async (user = 'host'): Promise<Room> => api(user, 'tasks/' + id)
  const action = (user: string, params: object, status = 200) =>
    api(user, 'tasks/' + id + '/actions', { revision: 1, ...params }, status)
  const send = (
    user: string,
    text: string,
    targets?: string[],
    status = 200,
    messageId = randomUUID(),
  ) => action(user, { action: 'message', text, targets, messageId }, status)
  const settle = () =>
    until(async () => {
      const r = await get()
      assert.equal(r.runs.filter((j) => j.stage === 'failed').length, 0)
      return (
        !r.task.moderator?.pending.length &&
        r.runs.every((j) => j.stage === 'completed' || j.stage === 'stopped')
      )
    })
  await settle()
  const [m1, m2] = (await get()).task.members
  const config = { action: 'moderator', enabled: true, includeShared: true }
  await action('outside', config, 404)
  await action('guest', config, 409)
  await action('provider', config)
  await action('guest', { ...config, enabled: false }, 403)
  assert.equal((await get()).task.moderator?.owner, 'provider')
  const dupe = randomUUID()
  const selected = [m1.id, m1.id, m2.id, 'user:guest', 'user:guest']
  await send('host', 'targeted', selected, 200, dupe)
  await send('host', 'targeted', selected, 200, dupe)
  await settle()
  assert.equal(messages.filter((x) => x.endsWith('targeted')).length, 2)
  const group = await get('guest')
  const tagged = group.events.filter((e) => e.text === 'targeted')
  assert.equal(tagged.length, 1)
  assert.deepEqual(tagged[0].targets, [m1.id, m2.id])
  assert.deepEqual(tagged[0].mentions, ['guest'])
  assert.deepEqual(group.unreadMentions, [tagged[0].seq])
  await send('host', 'human only', ['user:guest'])
  await send('host', 'unshared', ['user:outside'], 403)
  await send('host', 'mixed failure', [m1.id, 'share:' + unrelated.shareId], 403)
  await send('guest', 'ambiguous', ['all', m2.id], 400)
  assert.equal((await get('guest')).unreadMentions.length, 2)
  assert.equal((await api('guest', 'home')).tasks[0].mentionCount, 2)
  await api('guest', 'tasks/' + id + '/read-mentions', { through: tagged[0].seq })
  assert.equal((await get('guest')).unreadMentions.length, 1)
  assert.equal(messages.length, 4)
  await send('provider', 'everyone', ['all'])
  await settle()
  const all = (await get()).events.find((e) => e.everyone)!
  assert.deepEqual(all.mentions, ['host', 'guest'])
  assert.deepEqual(all.targets, [m1.id, m2.id])
  assert.equal(messages.length, 6)
  assert.equal(routes.length, 0)
  await send('guest', 'silence')
  await send('guest', 'both')
  await send('guest', 'invite')
  await settle()
  assert.equal(routes.length, 3)
  assert.ok(!JSON.stringify(routes).includes('NOT_IN_GROUP'))
  assert.ok(!routes.some((r) => r.candidates.some((c) => c.agent === 'antigravity')))
  assert.equal(messages.length, 9)
  assert.equal(messages.at(-1), 'claude invite')
  const after = await get()
  assert.equal(after.task.members.filter((m) => m.shareId === third.shareId).length, 1)
  assert.equal(after.events.filter((e) => e.kind === 'route').length, 3)
  assert.equal(after.events.filter((e) => e.kind === 'route')[0].targets?.length, 0)
  await send('guest', 'repeat', [after.task.members[2].id, 'share:' + third.shareId, 'user:host'])
  await settle()
  assert.equal(messages.length, 10)
  await send('guest', 'invalid')
  await settle()
  assert.equal(messages.length, 10)
  await send('guest', 'wait')
  await until(async () => routes.some((r) => r.current.text === 'wait'))
  await api('provider', 'teams/unshare', third)
  blocker.resolve()
  await settle()
  assert.equal(messages.length, 10)
  await action('host', { action: 'moderator', enabled: false })
  await send('host', 'normal')
  await settle()
  assert.equal(messages.length, 12)
  assert.equal(routes.length, 5)
  const quietRoom = await api('provider', 'tasks', {
    teamId,
    project,
    goal: 'silence',
    peers: [one, two],
    discussion: true,
    moderated: true,
  })
  const quiet = () => api('provider', 'tasks/' + quietRoom.id)
  await until(async () => !(await quiet()).task.moderator.pending.length)
  assert.equal((await quiet()).runs.length, 0)
  assert.equal((await quiet()).events.filter((e: any) => e.kind === 'route').length, 1)
  assert.equal(routes.at(-1)!.current.text, 'silence')
  assert.equal((await get()).task.moderator, undefined)
})
