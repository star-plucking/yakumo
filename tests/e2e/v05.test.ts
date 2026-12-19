import { randomUUID, createHash } from 'node:crypto'
import { localCall } from '../../apps/node/src/ipc.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { setDefaultCACertificates } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from '../../apps/hub/src/server.ts'
import { store } from '../../apps/hub/src/store.ts'
import { saveConfig, startNode, type Driver } from '../../apps/node/src/client.ts'
import type { Room, Task } from '../../packages/protocol/index.ts'

test('协作 · 默认单执行人、定向并行、消息附件、个人整理与通知', { timeout: 30000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sc-activity-')),
    tls = join(dir, 'tls'),
    data = join(dir, 'hub'),
    local = join(dir, 'local')
  mkdirSync(local)
  execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
  setDefaultCACertificates([readFileSync(join(tls, 'cert.pem'), 'utf8')])
  const s = store(data)
  s.createUser('alice')
  s.createUser('bob')
  const alice = 'collab=' + s.createSession('alice', 1),
    bob = 'collab=' + s.createSession('bob', 1)
  s.db.close()
  const app = await build(data, tls)
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  async function api(path: string, body?: object, cookie = alice, status = 200) {
    const res = await app.inject({
      method: body ? 'POST' : 'GET',
      url: '/api/' + path,
      payload: body,
      headers: { cookie },
    })
    assert.equal(res.statusCode, status, path + ': ' + res.body.slice(0, 120))
    return res.json()
  }

  const calls: { kind: string; prompt: string; exec: boolean; images: string[] }[] = []
  const driver: Driver = async (
    kind,
    _cwd,
    _tools,
    call,
    hook,
    _resume,
    _state,
    _review,
    restricted,
  ) => {
    const exit = Promise.withResolvers<{ code: number; signal: null }>()
    return {
      nativeId: randomUUID(),
      pid: undefined,
      canSteer: false,
      access: { requested: 'full', verification: 'requested', source: 'test' },
      async interrupt() {},
      async steer() {
        assert.fail('不能插入附件')
      },
      exited: exit.promise,
      async close() {
        exit.resolve({ code: 0, signal: null })
        return exit.promise
      },
      async send(prompt, _skills, images = []) {
        hook?.('turn/start')
        calls.push({
          kind,
          prompt,
          exec: !restricted,
          images: images.map((i) => readFileSync(i.path).toString('base64')),
        })
        if (prompt.includes('SUBMIT_DEMO'))
          await call('submit_for_acceptance', { summary: 'done', artifacts: [] })
        return '回答 ' + kind
      },
    }
  }
  const pair = await api('pair', { name: 'v05', ...(await api('pairs', {})) })
  const workspace = join(dir, 'work')
  mkdirSync(workspace)
  saveConfig(local, {
    ...pair,
    url,
    agents: ['codex', 'claude', 'dsh'],
    manager: 'dsh',
    enabled: true,
    workspaces: [{ id: 'one', path: workspace, project: 'app', alias: 'one', base: '' }],
  })
  const entered = Promise.withResolvers<void>(),
    proceed = Promise.withResolvers<void>()
  const n = startNode(local, driver, async (request) => {
    if (request.current.text === '改动前') {
      entered.resolve()
      await proceed.promise
    }
    return { picks: [2, 1], note: '两人回答' }
  })
  t.after(async () => {
    await n.close()
    await app.close()
    rmSync(dir, { recursive: true })
  })
  async function until(check: () => Promise<boolean>) {
    for (let i = 0; i < 180; i++) {
      if (await check()) return
      await delay(25)
    }
    assert.fail('timeout')
  }
  await until(async () => n.ready)
  await api('chat-default', { enabled: true })
  const target = { nodeId: pair.id, workspaceId: 'one', project: 'app' }
  const peers = ['codex', 'claude'].map((agent) => ({ ...target, agent }))
  const { id } = await api('tasks', { project: 'app', goal: 'one', discussion: true, peers })
  const path = 'tasks/' + id
  const read = (): Promise<Room> => api(path)
  const act = (args: object, status = 200) =>
    api(
      path + '/actions',
      { action: 'message', revision: 1, messageId: randomUUID(), ...args },
      alice,
      status,
    )
  const finish = async () =>
    until(async () => {
      const r = await read()
      return !r.task.moderator?.pending.length && r.runs.every((x) => x.stage === 'completed')
    })
  await finish()
  const [one, two] = (await read()).task.members.map((x) => x.id)
  const targets = [one, two]
  assert.deepEqual(
    calls.filter((x) => x.exec).map((x) => x.kind),
    ['codex'],
  )
  await act({ text: 'two' })
  await finish()
  assert.equal(calls.slice(-2).filter((x) => x.exec).length, 1)
  const key = randomUUID()
  for (let i = 0; i < 2; i++) await act({ text: 'three', targets, executor: two, messageId: key })
  await finish()
  assert.equal(calls.length, 6)
  assert.deepEqual(
    calls
      .slice(-2)
      .filter((x) => x.exec)
      .map((x) => x.kind),
    ['claude'],
  )
  await act({ text: 'all', targets: ['all'] })
  await finish()
  assert.ok(calls.slice(-2).every((x) => !x.exec))
  const parallel = [
    { id: one, instruction: 'work A' },
    { id: two, instruction: 'work B' },
  ]
  await act(
    { text: 'parallel', targets, parallel: [parallel[0], { ...parallel[1], instruction: 'work A' }] },
    400,
  )
  await act(
    { text: 'parallel', targets, parallel: [parallel[0], { ...parallel[1], id: 'outside' }] },
    403,
  )
  await act({ text: 'parallel', targets, parallel })
  await finish()
  assert.ok(
    calls.slice(-2).every((x) => x.exec && x.prompt.endsWith(x.kind === 'codex' ? 'work A' : 'work B')),
  )
  await act({ action: 'moderator', enabled: true })
  await act({ text: 'let manager pick' })
  await finish()
  assert.deepEqual(
    calls
      .slice(-2)
      .filter((x) => x.exec)
      .map((x) => x.kind),
    ['claude'],
  )
  const countBeforeEdit = calls.length
  await act({ text: '改动前' })
  await entered.promise
  const pending = (await read()).events.find((e) => e.text === '改动前')!
  await act({ action: 'edit_message', text: '请先暂停', expectedSeq: pending.seq, seq: pending.seq })
  proceed.resolve()
  await finish()
  assert.equal(calls.length, countBeforeEdit)
  assert.match((await read()).events.at(-1)!.text, /选人期间/)
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  )
  async function upload(name: string, bytes: Buffer, cookie = alice) {
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const { id } = await api('message-files', { name, size: bytes.length, sha256 }, cookie)
    const res = await app.inject({
      method: 'PUT',
      url: '/api/message-files/' + id + '?offset=0',
      headers: { cookie, 'content-type': 'application/octet-stream' },
      payload: bytes,
    })
    assert.equal(res.statusCode, 200)
    const file = await api('message-files/' + id + '/finish', {}, cookie)
    assert.equal(file.sha256, sha256)
    return id
  }
  const shot = await upload('image.png', png)
  const note = await upload('info.txt', Buffer.from('content-marker'))
  const privateId = await upload('bob.txt', Buffer.from('PRIVATE'), bob)
  await act({ text: 'attach', targets, uploadIds: [privateId] }, 403)
  await act({ text: 'attach', targets, discussionOnly: true, uploadIds: [shot, note] })
  await finish()
  for (const x of calls.slice(-2)) {
    assert.equal(x.exec, false)
    assert.match(x.prompt, /content-marker/)
    assert.deepEqual(x.images, [png.toString('base64')])
  }
  const r = await read()
  const origin = r.events.find((e) => e.text === 'attach')!
  assert.equal(origin.attachments!.length, 2)
  const route = '/api/' + path + '/files/' + origin.attachments![0] + '?preview=1'
  const image = await app.inject({ url: route, headers: { cookie: alice } })
  assert.equal(image.headers['content-type'], 'image/png')
  assert.deepEqual(image.rawPayload, png)
  assert.equal((await app.inject({ url: route, headers: { cookie: bob } })).statusCode, 404)
  assert.ok(
    r.events
      .filter((e) => e.kind === 'completed')
      .slice(-2)
      .every((e) => e.sourceSeq === origin.seq),
  )
  await api(path + '/preferences', { title: 'My title' })
  await api(path + '/preferences', { pinned: true })
  await api(path + '/preferences', { title: 'other' }, bob, 404)
  const row = (await api('home')).tasks.find((x: Task) => x.id === id)
  assert.equal(row.title, 'My title')
  assert.ok(row.pinnedAt)
  assert.deepEqual((await read()).task, r.task)
  await api('devices/' + pair.id + '/quota', {}, bob, 403)
  const explicit = await api('tasks', {
    project: 'app',
    discussion: true,
    peers,
    goal: 'select actor',
    executorIndex: 1,
  })
  await until(async () =>
    (await api('tasks/' + explicit.id)).runs.every((r: any) => r.stage === 'completed'),
  )
  assert.deepEqual(
    calls
      .slice(-2)
      .filter((c) => c.exec)
      .map((c) => c.kind),
    ['claude'],
  )
  const task = await api('tasks', {
    ...peers[0],
    goal: 'SUBMIT_DEMO',
    origin: { taskId: id, seq: origin.seq, includeFiles: true },
  })
  await until(async () => (await api('tasks/' + task.id)).task.state === 'review')
  const updated = await api('tasks/' + task.id)
  assert.equal(updated.task.origin.seq, origin.seq)
  assert.deepEqual(calls.at(-1)?.images, [png.toString('base64')])
  assert.equal(updated.task.artifacts.length, 2)
  await api(
    'tasks',
    {
      ...peers[0],
      goal: 'do not run',
      project: 'other',
      origin: { taskId: id, seq: origin.seq, includeFiles: true },
    },
    alice,
    403,
  )
  await api(
    'tasks',
    { ...peers[0], goal: 'blocked', origin: { taskId: id, seq: origin.seq, includeFiles: true } },
    bob,
    404,
  )
  assert.equal((await api('home')).tasks.find((x: Task) => x.id === task.id).notice.kind, 'review')
  await until(async () =>
    (await localCall(local, { op: 'status' })).notices.some(
      (e: any) => e.taskId === task.id && e.kind === 'review',
    ),
  )
  const dev = (await api('tasks', { ...peers[0], goal: '开发房间' })).id
  const taskPath = 'tasks/' + dev
  const settled = () =>
    until(async () => (await api(taskPath)).runs.every((x: any) => x.stage === 'completed'))
  await settled()
  await api(taskPath + '/actions', { action: 'bring', revision: 1, ...peers[1] })
  await settled()
  await api(taskPath + '/actions', {
    action: 'message',
    revision: 1,
    targets: ['all'],
    text: '开发房间全员通知',
    messageId: randomUUID(),
  })
  await settled()
  assert.equal(calls.slice(-2).filter((x) => x.exec).length, 0)
  const lead = (await api(taskPath)).task.members[0]
  await api(taskPath + '/actions', {
    action: 'message',
    revision: 1,
    targets: [lead.id],
    text: '仅主控',
    messageId: randomUUID(),
  })
  await settled()
  assert.ok(calls.at(-1)?.exec)
})
