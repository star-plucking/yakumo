import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { setDefaultCACertificates } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from '../../apps/hub/src/server.ts'
import { store } from '../../apps/hub/src/store.ts'
import { saveConfig, startNode, type Driver } from '../../apps/node/src/client.ts'
import { git } from '../../apps/node/src/files.ts'
import type { Device, Room } from '../../packages/protocol/index.ts'

async function until<T>(fn: () => Promise<T | undefined | false>) {
  for (let n = 0; n < 200; n++) {
    const result = await fn()
    if (result) return result
    await delay(50)
  }
  throw new Error('等待条件超时')
}

test('HTTPS / WSS 双节点、补丁复测、消息重放和授权隔离', { timeout: 45000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'collab-net-'))
  const tls = join(root, 'tls')
  execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
  setDefaultCACertificates([readFileSync(join(tls, 'cert.pem'), 'utf8')])
  const data = join(root, 'hub')
  const db = store(data)
  for (const name of ['one', 'two']) db.createUser(name, 'fixture')
  db.db.close()
  let app = await build(data, tls)
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const nodes: ReturnType<typeof startNode>[] = []
  t.after(async () => {
    for (const node of nodes) await node.close()
    await app.close()
    rmSync(root, { recursive: true })
  })
  async function login(name: string) {
    const req = await fetch(url + '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, password: 'fixture' }),
    })
    assert.equal(req.status, 200)
    return req.headers.get('set-cookie')!.split(';')[0]
  }
  const cookie = await login('one')
  const other = await login('two')
  async function request(path: string, body?: object, auth = cookie) {
    return fetch(url + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', cookie: auth },
      body: JSON.stringify(body),
    })
  }
  async function api(path: string, body?: object) {
    const r = await request(path, body)
    const json = (await r.json()) as any
    assert.equal(r.status, 200, JSON.stringify(json))
    return json
  }
  const sent: string[] = []
  const opened: string[] = []
  const blocked = Promise.withResolvers<void>()
  let held = Promise.withResolvers<void>()
  const driver: Driver = async (kind, cwd, tools, call, hook) => {
    opened.push(kind)
    const exited = Promise.withResolvers<{ code: number | null; signal: string | null }>()
    const status = { code: 0, signal: null }
    const invoke = async (name: string, args = {}) => (await call(name, args)) as any
    return {
      nativeId: randomUUID(),
      access: { requested: 'full', source: 'fixture', verification: 'requested' },
      canSteer: false,
      pid: undefined,
      exited: exited.promise,
      close: async () => {
        exited.resolve(status)
        return status
      },
      steer: async () => {},
      interrupt: async () => {
        blocked.resolve()
        held.resolve()
      },
      send: async (text) => {
        sent.push(kind)
        hook?.(kind === 'codex' ? 'turn/start' : 'session/update')
        if (text.includes('HOLD')) await blocked.promise
        if (text.includes('FREEZE')) await held.promise
        if (text.includes('REVIEW_TEXT'))
          await invoke('submit_for_acceptance', { summary: 'ready', artifacts: [] })
        if (text.includes('FIX_CSV')) {
          const [b] = await invoke('list_agents')
          assert.equal(b.agent, 'dsh')
          const file = join(cwd, 'export.mjs')
          writeFileSync(
            file,
            readFileSync(file, 'utf8').replace("csv, 'latin1'", "'\\uFEFF'+csv, 'utf8'"),
          )
          writeFileSync(join(cwd, 'change.patch'), git(cwd, 'diff', '--binary', 'HEAD') + '\n')
          const f = await invoke('publish_file', { kind: 'patch', path: 'change.patch' })
          await invoke('delegate', { ...b, goal: 'VERIFY_CSV', inputs: [f.id] })
        } else if (text.includes('VERIFY_CSV')) {
          const log = execFileSync(process.execPath, ['--test', '--test-reporter=tap', 'test.mjs'], {
            cwd,
            encoding: 'utf8',
            env: { ...process.env, NODE_TEST_CONTEXT: undefined },
          })
          writeFileSync(join(cwd, 'report.txt'), log)
          const f = await invoke('publish_file', { kind: 'report', path: 'report.txt' })
          await invoke('submit_result', { outputs: [f.id], summary: 'TESTS_PASS' })
        } else if (text.includes('TESTS_PASS')) {
          const data = await invoke('get_task')
          await invoke('submit_for_acceptance', {
            summary: 'verified',
            artifacts: data.artifacts.map((f: any) => f.id),
          })
        }
        return 'OK'
      },
    }
  }
  for (const kind of ['codex', 'dsh'] as const) {
    const dir = join(root, kind)
    mkdirSync(dir)
    const path = join(dir, 'project')
    execFileSync('scripts/sample.sh', [path])
    const { code } = await api('/pairs', {})
    const auth = await api('/pair', { code, name: kind })
    assert.equal((await request('/pair', { code, name: 'duplicate' })).status, 403)
    saveConfig(dir, {
      ...auth,
      enabled: true,
      url,
      agents: [kind],
      workspaces: [{ id: kind, project: 'CSV', alias: 'sample', base: '', path }],
    })
    nodes.push(startNode(dir, driver))
  }
  const online = async () => {
    const { devices } = (await api('/home')) as { devices: Device[] }
    return devices.length === 2 && devices.every((d) => d.online) && devices
  }
  const [a, b] = await until(online)
  const create = async (d: Device, goal: string) =>
    (await api('/tasks', { goal, project: 'CSV', workspaceId: d.name, agent: d.name, nodeId: d.id }))
      .id as string
  const get = async (id: string) => (await api('/tasks/' + id)) as Room
  const action = (id: string, a: object) => api('/tasks/' + id + '/actions', { revision: 1, ...a })
  const id = await create(b, 'HOLD')
  await until(async () => sent.length === 1)
  assert.deepEqual(sent, ['dsh'])
  assert.equal((await request('/tasks/' + id, undefined, other)).status, 404)
  assert.equal(
    (
      await request(
        '/tasks',
        { goal: 'oops', project: 'CSV', nodeId: b.id, workspaceId: 'dsh', agent: 'dsh' },
        other,
      )
    ).status,
    403,
  )
  const body = { action: 'message', messageId: randomUUID(), text: 'second' }
  await action(id, body)
  await action(id, body)
  await until(async () => (await get(id)).runs[1]?.stage === 'pending')
  assert.deepEqual(sent, ['dsh'])
  await app.close()
  // Simulate a missing acknowledgement. On restart the Hub sends the same command ID again.
  const disk = store(data)
  disk.run("UPDATE commands SET run=json_set(run,'$.stage','queued') WHERE rowid=1")
  disk.db.close()
  blocked.resolve()
  await delay(100)
  app = await build(data, tls)
  await app.listen({ host: '127.0.0.1', port: Number(new URL(url).port) })
  await until(online)
  await until(async () => (await get(id)).runs.every((r) => r.stage === 'completed'))
  assert.deepEqual(sent, ['dsh', 'dsh'])
  assert.equal(opened.length, 1)
  const room = await get(id)
  assert.deepEqual(
    room.events.map((e) => e.seq),
    room.events.map((_, i) => i + 1),
  )
  assert.equal((await api('/tasks/' + id + '?after=2')).events.length, room.events.length - 2)
  const next = await create(a, 'FIX_CSV')
  const review = await until(async () => {
    const r = await get(next)
    const failed = r.runs.find((x) => x.stage === 'failed')
    assert.ok(!failed, failed?.reason)
    return r.task.state === 'review' && r.runs.every((r) => r.stage === 'completed') && r
  })
  assert.equal(review.task.members.length, 2)
  assert.equal(review.task.assignments.length, 1)
  assert.deepEqual(opened, ['dsh', 'codex', 'dsh'])
  const [patch, report] = review.task.artifacts
  assert.deepEqual(report.inputs, [patch.id])
  assert.equal(git(join(root, 'dsh', 'project'), 'status', '--porcelain'), '')
  const file = '/tasks/' + next + '/files/' + report.id
  assert.equal((await request(file, undefined, other)).status, 404)
  assert.match(await (await request(file)).text(), /pass 1/)
  assert.equal(
    (
      await request('/tasks/' + next + '/actions', {
        revision: 1,
        action: 'accept',
        artifacts: [report.id],
      })
    ).status,
    409,
  )
  await action(next, { action: 'return', text: '空输入也要复测' })
  assert.equal(
    (await request('/tasks/' + next + '/actions', { revision: 1, action: 'accept' })).status,
    409,
  )
  assert.equal(
    (await request('/tasks/' + next + '/actions', { revision: 2, action: 'accept' })).status,
    409,
  )
  await action(next, { revision: 2, action: 'cancel' })
  await until(async () => (await get(next)).task.state === 'cancelled')
  assert.equal((await request(file)).status, 200)
  const text = await create(a, 'REVIEW_TEXT')
  await until(async () => {
    const r = await get(text)
    return r.task.state === 'review' && r.runs[0].stage === 'completed'
  })
  await action(text, { action: 'accept', artifacts: [] })
  await until(async () => {
    const r = await get(text)
    return r.task.state === 'done' && r.runs.at(-1)?.stage === 'stopped'
  })
  held = Promise.withResolvers<void>()
  const freeze = await create(b, 'FREEZE')
  await until(async () => (await get(freeze)).runs[0].stage === 'accepted')
  await action(freeze, { action: 'message', messageId: randomUUID(), text: 'must not run' })
  await until(async () => (await get(freeze)).runs[1].stage === 'pending')
  const count = sent.length
  nodes[1].disconnect()
  await until(async () => !(await api('/home')).devices[1].online)
  await api('/devices/' + b.id + '/revoke', {})
  await until(async () => (await api('/home')).devices[1].revokedAt)
  assert.ok((await get(freeze)).runs.every((r) => r.stage === 'stopped'))
  assert.equal(sent.length, count)
  await action(freeze, { action: 'cancel' })
  assert.equal((await get(freeze)).task.state, 'cancelled')
  await api('/devices/' + a.id + '/revoke', {})
  await until(async () => (await api('/home')).devices[0].revokedAt)
  assert.equal(
    (
      await request('/tasks', {
        goal: 'revoked',
        project: 'CSV',
        nodeId: b.id,
        workspaceId: 'dsh',
        agent: 'dsh',
      })
    ).status,
    403,
  )
})
