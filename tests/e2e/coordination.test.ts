import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { setDefaultCACertificates } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import { store } from '../../apps/hub/src/store.ts'
import { build } from '../../apps/hub/src/server.ts'
import { saveConfig, startNode, readConfig, type Driver } from '../../apps/node/src/client.ts'
import type { Room } from '../../packages/protocol/index.ts'

test('总聊隔离、持久化与派工，改派和已有会话，离线动作白名单', { timeout: 30000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'collab-team-'))
  const tls = join(root, 'tls')
  execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
  const cert = join(tls, 'cert.pem')
  setDefaultCACertificates([readFileSync(cert, 'utf8')])
  const db = store(root)
  for (const name of ['alice', 'bob']) db.createUser(name, 'test-secret')
  const cookie = 'collab=' + db.login('alice', 'test-secret')
  const other = 'collab=' + db.login('bob', 'test-secret')
  db.db.close()
  let app = await build(root, tls)
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  async function request(path: string, body?: object, auth = cookie) {
    return fetch(url + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie: auth, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }
  async function api(path: string, body?: object) {
    const res = await request(path, body)
    const data = (await res.json()) as any
    assert.equal(res.status, 200, JSON.stringify(data))
    return data
  }
  const nodes: ReturnType<typeof startNode>[] = []
  t.after(async () => {
    for (const n of nodes) await n.close()
    await app.close()
    rmSync(root, { recursive: true })
  })
  async function until(f: () => Promise<boolean>) {
    for (let i = 0; i < 180; i++) {
      if (await f()) return
      await delay(40)
    }
    assert.fail('等待回执超时')
  }
  const sessions: string[] = []
  const inputs: string[] = []
  const driver: Driver = async (kind, cwd, tools, call, hook, resume) => {
    const nativeId = resume || randomUUID()
    sessions.push(nativeId)
    const status = { code: 0, signal: null }
    const exited = Promise.withResolvers<typeof status>()
    return {
      nativeId,
      access: { requested: 'full', verification: 'requested', source: 'fixture' },
      pid: undefined,
      canSteer: false,
      steer: async () => {},
      interrupt: async () => {},
      close: async () => {
        exited.resolve(status)
        return status
      },
      exited: exited.promise,
      send: async (text) => {
        inputs.push(text)
        hook?.('turn/start')
        if (text.endsWith('SAVE_NOTE')) await call('remember', { label: '格式', value: 'concise' })
        if (text.endsWith('NEW_WORK')) {
          const target = ((await call('list_agents', {})) as any[]).find(
            (a) => a.project === 'App' && a.agent === 'codex',
          )
          await call('create_task', { ...target, goal: 'draft' })
        }
        return 'REPLY_OK'
      },
    }
  }
  for (const id of ['office', 'test']) {
    const { code } = await api('/pairs', {})
    const pair = await api('/pair', { code, name: id })
    const path = join(root, id)
    mkdirSync(path)
    saveConfig(path, {
      ...pair,
      url,
      enabled: true,
      manager: id === 'office' ? 'dsh' : undefined,
      agents: id === 'office' ? ['codex', 'dsh', 'zcode', 'claude', 'antigravity'] : [],
      workspaces: [{ id, project: 'App', alias: id, path, base: '' }],
      actions:
        id === 'test'
          ? [
              {
                id: 'verify',
                version: '2',
                workspaceId: id,
                program: process.execPath,
                args: ['-e', 'console.log("fixed action")'],
              },
            ]
          : [],
    })
    nodes.push(startNode(path, driver))
  }
  await until(async () => nodes.every((n) => n.ready))
  const {
    generalId: id,
    devices: [d, r],
  } = await api('/home')
  const get = async (id: string) => (await api('/tasks/' + id)) as Room
  const act = (id: string, data: object) => api('/tasks/' + id + '/actions', { revision: 1, ...data })
  const send = (id: string, text: string) =>
    act(id, { action: 'message', text, messageId: randomUUID() })
  const finish = async (id: string) =>
    until(async () => (await get(id)).runs.every((r) => ['completed', 'stopped'].includes(r.stage)))
  assert.equal(d.runtimes.length, 5)
  assert.equal(r.runtimes.length, 0)
  assert.ok(!JSON.stringify(r).includes('fixed action'))
  assert.equal((await request('/tasks/' + id, undefined, other)).status, 404)
  assert.equal(
    (await request('/tasks/' + id + '/actions', { revision: 1, action: 'cancel' })).status,
    400,
  )
  await send(id, 'SAVE_NOTE')
  await finish(id)
  assert.equal((await get(id)).memories?.[0].value, 'concise')
  await act(id, { action: 'clear_context' })
  await app.close()
  app = await build(root, tls)
  await app.listen({ host: '127.0.0.1', port: Number(new URL(url).port) })
  await until(async () => (await api('/home')).devices.every((d: any) => d.online))
  assert.equal((await api('/home')).generalId, id)
  await send(id, 'again')
  await finish(id)
  assert.match(inputs.at(-1)!, /concise/)
  assert.doesNotMatch(inputs.at(-1)!, /SAVE_NOTE/)
  await act(id, { action: 'forget', label: '格式' })
  await send(id, 'NEW_WORK')
  await finish(id)
  assert.doesNotMatch(inputs.at(-2)!, /concise/)
  const [newTask] = (await api('/home')).tasks
  const job = newTask.id
  await finish(job)
  assert.equal((await get(job)).task.parent, id)
  assert.ok((await get(id)).events.find((e) => e.link === job))
  const native = sessions.at(-1)
  await nodes[0].close()
  nodes[0] = startNode(join(root, 'office'), driver)
  await until(async () => nodes[0].ready)
  await send(job, 'continue')
  await finish(job)
  assert.equal(sessions.at(-1), native)
  const lead = (await get(job)).task.members[0]
  await act(job, { action: 'handoff', nodeId: d.id, workspaceId: 'office', agent: 'zcode' })
  await finish(job)
  const transferred = await get(job)
  assert.equal(transferred.task.members[0].agent, 'zcode')
  assert.equal(transferred.task.members.find((m) => m.id === lead.id)?.binding, 'retired')
  assert.match(inputs.at(-1)!, /REPLY_OK/)
  assert.equal(
    (
      await request('/tasks/' + job + '/actions', {
        action: 'message',
        messageId: randomUUID(),
        target: lead.id,
        text: 'old',
        revision: 1,
      })
    ).status,
    409,
  )
  const { code } = await api('/tasks/' + job + '/invite', {
    nodeId: d.id,
    workspaceId: 'office',
    agent: 'antigravity',
  })
  const bin = resolve('apps/node/src/join.ts')
  const child = spawn(process.execPath, [bin, 'antigravity', join(root, 'office')], {
    env: { ...process.env, COLLAB_NODE_DIR: join(root, 'office'), NODE_EXTRA_CA_CERTS: cert },
  })
  t.after(() => {
    child.stdin.end()
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let counter = 0
  async function mcp(name: string, args: object) {
    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: ++counter,
        method: 'tools/call',
        params: { name, arguments: args },
      }) + '\n',
    )
    const line = await lines.next()
    const response = JSON.parse(line.value!).result
    if (response.isError) throw new Error(response.content[0].text)
    return JSON.parse(response.content[0].text)
  }
  await assert.rejects(mcp('read_inbox', {}), /join_task/)
  const joinResult = await mcp('join_task', { code })
  assert.equal(joinResult.taskId, job)
  const replay = await fetch(url + '/api/join', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + readConfig(join(root, 'office')).secret,
    },
    body: JSON.stringify({ code, agent: 'antigravity', workspaceId: 'office' }),
  })
  assert.equal(replay.status, 403)
  const count = sessions.length
  await act(job, {
    action: 'message',
    target: joinResult.memberId,
    text: 'hello existing',
    messageId: randomUUID(),
  })
  assert.ok((await mcp('read_inbox', {})).some((e: any) => e.text === 'hello existing'))
  assert.equal(sessions.length, count)
  await mcp('send_message', { text: 'from external' })
  assert.equal((await get(job)).events.at(-1)!.text, 'from external')
  await mcp('leave_task', {})
  await assert.rejects(mcp('get_task', {}), /join_task/)
  child.stdin.end()
  const action = {
    nodeId: r.id,
    agent: 'action',
    project: 'App',
    workspaceId: 'test',
    actionId: 'verify',
    version: '2',
    goal: 'run fixed action',
  }
  assert.equal((await request('/tasks', { ...action, version: '1' })).status, 409)
  const work = await api('/tasks', { ...action, program: 'false', args: ['no'] })
  await finish(work.id)
  const result = await get(work.id)
  assert.equal(result.task.state, 'review')
  assert.equal(result.runs[0].exitCode, 0)
  assert.ok(result.events.some((e) => e.text.includes('fixed action')))
  assert.equal(result.task.artifacts[0].kind, 'report')
  assert.equal(sessions.length, count)
  await act(job, { action: 'cancel' })
  await until(async () => (await get(job)).task.state === 'cancelled')
})
