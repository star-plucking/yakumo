import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setDefaultCACertificates } from 'node:tls'
import { randomUUID } from 'node:crypto'
import { store } from '../../apps/hub/src/store.ts'
import { build } from '../../apps/hub/src/server.ts'
import { saveConfig } from '../../apps/node/src/client.ts'
import type { Task } from '../../packages/protocol/index.ts'
test('Claude Desktop 一次性加入、桌面会话隔离、群聊成员邀请和撤回', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sc-desktop-chat-')),
    tls = join(root, 'tls')
  execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
  const cert = join(tls, 'cert.pem')
  setDefaultCACertificates([readFileSync(cert, 'utf8')])
  const db = store(root)
  const create = (name: string) => {
    db.createUser(name, 'test')
    return 'collab=' + db.login(name, 'test')
  }
  const alice = create('alice'),
    bob = create('bob'),
    other = create('other')
  const teamId = '@team:' + randomUUID()
  db.run('INSERT INTO teams VALUES(?,?,?)', teamId, 'room', 'alice')
  for (const name of ['alice', 'bob']) db.run('INSERT INTO team_members VALUES(?,?)', teamId, name)
  function add(group: boolean, goal: string) {
    const task: Task = {
      id: randomUUID(),
      goal,
      project: 'DEMO',
      seq: 0,
      state: 'working',
      criteria: '',
      revision: 1,
      teamId: group ? teamId : undefined,
      owner: group ? 'alice' : 'bob',
      discussion: true,
      members: [],
      artifacts: [],
      assignments: [],
    }
    db.event(task, 'goal', task.owner, goal)
    return task.id
  }
  const privateId = add(false, 'private'),
    teamRoom = add(true, 'team')
  db.db.close()
  const hub = await build(root, tls)
  const url = await hub.listen({ host: '127.0.0.1', port: 0 })
  async function api(cookie: string, path: string, body?: object, status = 200) {
    const r = await fetch(url + '/api/' + path, {
      headers: { cookie, 'content-type': 'application/json' },
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
    })
    const v = (await r.json()) as any
    assert.equal(r.status, status, JSON.stringify(v.error))
    return v
  }
  const pair = await api(bob, 'pair', { ...(await api(bob, 'pairs', {})), name: 'Laptop' })
  const dir = join(root, 'node')
  mkdirSync(dir)
  const file = join(dir, 'config.json')
  const workspaces = [{ id: 'w', alias: 'ws', project: 'DEMO', path: dir, base: '' }]
  saveConfig(dir, { ...pair, url, enabled: true, agents: ['claude'], workspaces })
  const reg = await fetch(url + '/api/local/register', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + pair.secret, 'content-type': 'application/json' },
    body: JSON.stringify({ ...workspaces[0], explicit: true }),
  })
  assert.ok(reg.ok)
  const child = spawn(process.execPath, [resolve('apps/node/src/desktop-chat.ts')], {
    env: { ...process.env, COLLAB_NODE_DIR: dir, NODE_EXTRA_CA_CERTS: cert },
  })
  t.after(async () => {
    child.stdin.end()
    await hub.close()
    rmSync(root, { recursive: true })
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
    const r = JSON.parse((await lines.next()).value!).result
    if (r.isError) throw Error(r.content[0].text)
    return JSON.parse(r.content[0].text)
  }
  const target = { workspaceId: 'w', nodeId: pair.id, agent: 'claude' }
  const invite = (id: string) => api(bob, 'tasks/' + id + '/invite', target)
  await api(other, 'tasks/' + teamRoom + '/invite', target, 404)
  await api(alice, 'tasks/' + teamRoom + '/invite', target, 403)
  await api(bob, 'tasks/' + teamRoom + '/invite', { ...target, workspaceId: 'no' }, 403)
  await assert.rejects(mcp('read_inbox', {}), /join_task/)
  const code = await invite(teamRoom)
  const a = await mcp('join_task', code)
  assert.equal(a.taskId, teamRoom)
  await assert.rejects(mcp('join_task', code), /邀请/)
  const b = await mcp('join_task', await invite(privateId))
  assert.notEqual(a.connection, b.connection)
  assert.equal((await mcp('get_task', { connection: b.connection })).goal, 'private')
  const room = (await api(alice, 'tasks/' + teamRoom)).task
  assert.equal(room.members[0].sponsor, 'bob')
  assert.equal(room.members[0].desktop, true)
  await api(alice, 'tasks/' + teamRoom + '/actions', {
    revision: 1,
    action: 'message',
    targets: [a.memberId],
    text: 'ping',
    messageId: randomUUID(),
  })
  assert.ok((await mcp('read_inbox', { connection: a.connection })).some((e: any) => e.text === 'ping'))
  assert.ok(!(await mcp('read_inbox', { connection: b.connection })).some((e: any) => e.text === 'ping'))
  await mcp('send_message', { connection: a.connection, text: 'pong' })
  assert.equal((await api(alice, 'tasks/' + teamRoom)).events.at(-1).text, 'pong')
  await mcp('leave_task', { connection: b.connection })
  await assert.rejects(mcp('read_inbox', { connection: b.connection }), /join_task/)
  const unused = await invite(teamRoom)
  await api(alice, 'teams/remove', { teamId, person: 'bob' })
  await assert.rejects(mcp('get_task', { connection: a.connection }), /绑定/)
  await api(bob, 'teams/join', await api(alice, 'teams/invite', { teamId }))
  await assert.rejects(mcp('join_task', unused), /邀请/)
  assert.ok(readFileSync(file).length > 0)
})
