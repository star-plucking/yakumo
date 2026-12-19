import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { setDefaultCACertificates } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from '../../apps/hub/src/server.ts'
import { store, hash } from '../../apps/hub/src/store.ts'
import { saveConfig, startNode, type Driver } from '../../apps/node/src/client.ts'
import { localCall } from '../../apps/node/src/ipc.ts'
import { download } from '../../apps/node/src/transfer.ts'
import { chunkSize, type Room } from '../../packages/protocol/index.ts'

test('本机关联、一次性草稿、限定派工、实时目录与断点传输', { timeout: 65000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'collab-desk-'))
  const tls = join(root, 'tls')
  execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
  setDefaultCACertificates([readFileSync(join(tls, 'cert.pem'), 'utf8')])
  const data = join(root, 'hub')
  const db = store(data)
  for (const u of ['alice', 'bob', 'stranger']) db.createUser(u, 'fixture')
  const cookie = (u: string) => 'collab=' + db.login(u, 'fixture')
  const alice = cookie('alice'),
    bob = cookie('bob'),
    other = cookie('alice'),
    stranger = cookie('stranger')
  db.db.close()
  let app = await build(data, tls)
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const nodes: ReturnType<typeof startNode>[] = []
  t.after(async () => {
    await Promise.all(nodes.map((n) => n.close()))
    await app.close()
    rmSync(root, { recursive: true })
  })
  const req = (owner: string, path: string, body?: object) =>
    fetch(url + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie: owner, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  async function api(owner: string, path: string, body?: object, status = 200) {
    const res = await req(owner, path, body)
    const json = (await res.json()) as any
    assert.equal(res.status, status, JSON.stringify(json).slice(0, 200))
    return json
  }
  async function until(f: () => Promise<boolean>) {
    for (let i = 0; i < 220; i++) {
      if (await f()) return
      await delay(50)
    }
    throw Error('等待回执超时')
  }
  const sent: string[] = []
  const driver: Driver = async (kind, cwd, tools, call, hook) => {
    const status = { code: 0, signal: null }
    const ended = Promise.withResolvers<typeof status>()
    return {
      nativeId: randomUUID(),
      access: { requested: 'full', verification: 'requested', source: 'fixture' },
      canSteer: false,
      pid: undefined,
      exited: ended.promise,
      close: async () => {
        ended.resolve(status)
        return status
      },
      interrupt: async () => {},
      steer: async () => {},
      send: async (text) => {
        sent.push(kind)
        hook?.('turn/start')
        if (text.endsWith('DELEGATE_NOW')) {
          const targets = (await call('list_agents', {})) as { memberId: string; scope: string }[]
          const worker = targets.find((x) => x.scope === 'task')
          assert.ok(worker)
          await call('delegate', { memberId: worker.memberId, goal: 'verify again', inputs: [] })
        }
        if (kind === 'dsh') await call('submit_result', { summary: 'reviewed', outputs: [] })
        return 'ok'
      },
    }
  }
  const connect = async (owner: string, name: string, agent: 'codex' | 'dsh') => {
    const proof = randomUUID()
    const pending = await api('', '/device-pairings', { name, account: 'linux', agents: [agent], proof })
    assert.equal((await api(owner, '/device-pairings/' + pending.code)).name, name)
    await api(owner, '/device-approve', { code: pending.code })
    await api('', '/device-poll', { id: pending.id, proof: 'invalid' }, 403)
    const device = await api('', '/device-poll', { id: pending.id, proof })
    await api('', '/device-poll', { id: pending.id, proof }, 403)
    const dir = join(root, name)
    mkdirSync(dir)
    const path = join(root, 'project-' + name)
    if (name === 'A') execFileSync('scripts/sample.sh', [path])
    else mkdirSync(path)
    saveConfig(dir, { ...device, url, secret: proof, enabled: true, agents: [agent], workspaces: [] })
    const node = startNode(dir, driver)
    nodes.push(node)
    await until(async () => node.ready)
    const ipc = (op: string, args = {}) => localCall(dir, { op, ...args })
    const launch = await ipc('open', { path, project: 'demo' })
    const ticket = launch.url.split('/').at(-1)
    await api(stranger, '/local/consume', { id: ticket }, 403)
    const link = await api(owner, '/local/consume', { id: ticket })
    await api(owner, '/local/consume', { id: ticket }, 403)
    const duplicate = await ipc('open', { path })
    assert.equal(launch.workspace.id, duplicate.workspace.id)
    assert.equal(link.workspaceId, launch.workspace.id)
    assert.equal((await api(owner, '/home')).local.nodeId, device.id)
    assert.ok(!JSON.stringify(await api(owner, '/home')).includes(root))
    return {
      node,
      dir,
      path,
      ipc,
      target: { nodeId: device.id, workspaceId: launch.workspace.id, agent },
    }
  }
  const a = await connect(alice, 'A', 'codex')
  const b = await connect(bob, 'B', 'dsh')
  assert.equal((await api(other, '/home')).local, undefined)
  const { id: request } = await api(other, '/local-links', { kind: 'identify' })
  await assert.rejects(b.ipc('confirm', { id: request }), /账号/)
  await a.ipc('confirm', { id: request })
  await assert.rejects(a.ipc('confirm', { id: request }), /过期/)
  assert.equal((await api(other, '/home')).local.nodeId, a.target.nodeId)
  await api(other, '/logout', {})
  await api(other, '/home', undefined, 401)
  const create = { ...a.target, goal: 'demo', project: 'demo', draftId: randomUUID() }
  const { id } = await api(alice, '/tasks', create)
  assert.equal((await api(alice, '/tasks', create)).id, id)
  const room = '/tasks/' + id
  const get = async () => (await api(alice, room)) as Room
  const finish = () =>
    until(async () => (await get()).runs.every((r) => ['stopped', 'completed'].includes(r.stage)))
  await finish()
  assert.equal(sent.length, 1)
  await a.ipc('pause')
  await until(async () => (await api(alice, '/home')).devices[0].paused)
  await api(alice, '/tasks', { ...create, draftId: randomUUID() }, 403)
  await api(alice, room + '/actions', {
    action: 'message',
    revision: 1,
    messageId: randomUUID(),
    text: 'continue',
  })
  await finish()
  await a.ipc('resume')
  await until(async () => !(await api(alice, '/home')).devices[0].paused)
  const invite = await api(alice, room + '/people', { person: 'bob', scope: 'room' })
  await api(bob, '/accept-invite', { code: invite.code })
  const { memberId } = await api(bob, room + '/actions', {
    revision: 1,
    action: 'bring',
    allowDelegate: true,
    ...b.target,
  })
  const second = await api(alice, '/tasks', { ...create, draftId: randomUUID() })
  const delegate = {
    revision: 1,
    action: 'delegate_member',
    target: memberId,
    goal: 'review',
    inputs: [],
  }
  await api(alice, '/tasks/' + second.id + '/actions', delegate, 400)
  await api(alice, room + '/actions', delegate)
  await finish()
  assert.equal((await get()).task.assignments[0].result, 'reviewed')
  await api(alice, room + '/actions', {
    revision: 1,
    action: 'message',
    messageId: randomUUID(),
    text: 'DELEGATE_NOW',
  })
  await finish()
  assert.equal((await get()).task.assignments[1].result, 'reviewed')
  await api(bob, room + '/actions', { revision: 1, action: 'withdraw', target: memberId })
  await finish()
  await api(alice, room + '/actions', delegate, 403)
  assert.equal(sent.filter((k) => k === 'dsh').length, 2)
  const file = join(b.path, '样例.txt')
  writeFileSync(file, 'first')
  symlinkSync('/etc/hostname', join(b.path, 'link'))
  const share = await b.ipc('share', { taskId: id, path: b.path })
  const folder = (op: string, args = {}, status = 200, who = alice) =>
    api(who, room + '/folder', { op, shareId: share.id, path: '样例.txt', ...args }, status)
  assert.equal((await folder('list', { path: '' })).total, 1)
  await folder('read', { path: '../sibling' }, 409)
  await folder('read', { path: 'link' }, 409)
  await folder('read', {}, 404, stranger)
  const v1 = await folder('read')
  assert.equal(v1.text, 'first')
  const p = await folder('propose', { sha256: v1.sha256, text: 'next' })
  await folder('apply', { id: p.id }, 403)
  writeFileSync(file, 'changed')
  await folder('apply', { id: p.id }, 409, bob)
  await folder('publish', { sha256: v1.sha256 }, 409)
  assert.equal(readFileSync(file, 'utf8'), 'changed')
  const v2 = await folder('read')
  const fresh = await folder('propose', { sha256: v2.sha256, text: 'new content' })
  await folder('apply', { id: fresh.id }, 200, bob)
  assert.equal(readFileSync(file, 'utf8'), 'new content')
  const fixed = await folder('publish', { sha256: hash('new content') })
  await folder('revoke', {}, 200, bob)
  await folder('list', { path: '' }, 403)
  const again = await b.ipc('share', { taskId: id, path: b.path })
  b.node.disconnect()
  await until(async () => !(await api(bob, '/home')).devices[0].online)
  await folder('read', { shareId: again.id }, 409)
  assert.equal(await (await req(alice, room + '/files/' + fixed.id)).text(), 'new content')
  const bytes = randomBytes(17 * chunkSize + 19)
  const meta = { name: 'report.bin', sha256: hash(bytes), kind: 'file', size: bytes.length, base: '' }
  const start = () => api(alice, room + '/uploads', meta)
  const transfer = await start()
  const prefix = room + '/uploads/' + transfer.id
  const put = (cookie: string, offset: number, body: Buffer<ArrayBuffer>) =>
    fetch(url + '/api' + prefix + '?offset=' + offset, {
      method: 'PUT',
      headers: { cookie, 'content-type': 'application/octet-stream' },
      body,
    })
  assert.equal((await put(stranger, 0, bytes.subarray(0, 20))).status, 404)
  assert.equal((await put(alice, 0, bytes.subarray(0, chunkSize))).status, 200)
  assert.equal((await put(alice, 0, bytes.subarray(0, chunkSize))).status, 409)
  await api(alice, prefix + '/finish', {}, 409)
  await app.close()
  app = await build(data, tls)
  await app.listen({ host: '127.0.0.1', port: Number(new URL(url).port) })
  assert.equal((await start()).offset, chunkSize)
  for (let offset = chunkSize; offset < bytes.length; offset += chunkSize)
    assert.equal((await put(alice, offset, bytes.subarray(offset, offset + chunkSize))).status, 200)
  const f = await api(alice, prefix + '/finish', {})
  assert.equal((await api(alice, prefix + '/finish', {})).id, f.id)
  const corrupt = await api(alice, room + '/uploads', { ...meta, size: 3, name: 'corrupt' })
  const wrong = room + '/uploads/' + corrupt.id
  await fetch(url + '/api' + wrong + '?offset=0', {
    method: 'PUT',
    headers: { cookie: alice, 'content-type': 'application/octet-stream' },
    body: '123',
  })
  await api(alice, wrong + '/finish', {}, 409)
  assert.equal((await get()).task.artifacts.length, 2)
  let calls = 0
  const source = async (path: string, init?: RequestInit) => {
    if (++calls === 3) throw Error('中断')
    return fetch(url + '/api' + path, { ...init, headers: { ...init?.headers, cookie: alice } })
  }
  await assert.rejects(download(source, a.dir, id, {}, f), /中断/)
  const resumed = await download(
    async (path, init) => {
      if (calls === 3) assert.equal((init?.headers as any).range, 'bytes=2097152-3145727')
      return source(path, init)
    },
    a.dir,
    id,
    {},
    f,
  )
  assert.equal(hash(readFileSync(resumed.path)), meta.sha256)
  await until(async () => a.node.ready && b.node.ready)
  writeFileSync(join(a.path, 'new.txt'), 'keep me')
  writeFileSync(join(a.path, 'skip.txt'), 'local only')
  const gitInfo = await api(alice, room + '/changes', a.target)
  assert.ok(gitInfo.newFiles.includes('new.txt'))
  await api(bob, room + '/changes', a.target, 403)
  const patch = await api(alice, room + '/changes', {
    ...a.target,
    base: gitInfo.base,
    paths: ['new.txt'],
  })
  assert.equal(patch.kind, 'patch')
  const diff = await (await req(alice, room + '/files/' + patch.id)).text()
  assert.match(diff, /keep me/)
  assert.doesNotMatch(diff, /local only/)
  const saved = await api(bob, room + '/save', { file: f.id, nodeId: b.target.nodeId })
  assert.equal(saved.sha256, meta.sha256)
  await api(bob, room + '/save', { file: f.id, nodeId: a.target.nodeId }, 403)
  await api(alice, room + '/actions', { revision: 1, action: 'cancel' })
  await until(async () => (await get()).task.state === 'cancelled')
  assert.equal((await get()).folders?.length, 0)
})
