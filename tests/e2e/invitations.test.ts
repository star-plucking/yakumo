import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { build } from '../../apps/hub/src/server.ts'
import { store } from '../../apps/hub/src/store.ts'
import { rooms } from '../../apps/hub/src/rooms.ts'
import type { Device } from '../../packages/protocol/index.ts'

test('最近邀请 · 真人定向邀请、房间和项目范围、拒绝、撤回、过期、重启和加入团队', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'yk-invites-'))
  const tls = join(root, 'tls')
  execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
  const db = store(root)
  const account = (name: string) => {
    db.createUser(name)
    return 'collab=' + db.createSession(name, 1)
  }
  const alice = account('Alice'),
    bob = account('小桥'),
    eve = account('Eve')
  const d: Device = {
    id: 'pc',
    name: '电脑',
    online: true,
    enabled: true,
    version: 1,
    workspaces: [{ id: 'w', alias: '主仓库', project: 'robot', base: '' }],
    runtimes: [{ kind: 'codex', version: '1', delivery: 'steer' }],
  }
  db.run('INSERT INTO devices VALUES(?,?,?,?)', d.id, 'Alice', 'fixture', JSON.stringify(d))
  const service = rooms(db, () => true)
  const newRoom = () =>
    service.create('Alice', {
      project: 'robot',
      nodeId: 'pc',
      workspaceId: 'w',
      agent: 'codex',
      goal: '',
    }).id
  const first = newRoom(),
    second = newRoom()
  db.db.close()
  let app = await build(root, tls)
  t.after(async () => {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  })
  async function api(cookie: string, path: string, body?: object, status = 200) {
    const r = await app.inject({
      method: body ? 'POST' : 'GET',
      url: '/api' + path,
      headers: { cookie },
      payload: body,
    })
    assert.equal(r.statusCode, status, path + ' ' + r.body.slice(0, 220))
    return r.json()
  }
  const home = (cookie: string) => api(cookie, '/home')
  const direct = { scope: 'room', target: second, person: '小桥' }
  const send = (payload = direct) => api(alice, '/invitations', payload)
  const respond = (cookie: string, id: string, action = 'accept', status = 200) =>
    api(cookie, '/invitations/' + id, { action }, status)
  await api(alice, '/invitations', direct, 403)
  const old = await api(alice, '/tasks/' + first + '/people', { person: '小桥', scope: 'room' })
  assert.deepEqual((await home(alice)).recentPeople, ['小桥'])
  assert.deepEqual((await home(bob)).invitations, [])
  await api(bob, '/accept-invite', { code: old.code })
  const invite = await send()
  assert.equal((await send()).id, invite.id)
  assert.equal((await home(bob)).invitations.length, 1)
  assert.deepEqual((await home(eve)).invitations, [])
  assert.deepEqual((await home(eve)).recentPeople, [])
  await api(bob, '/tasks/' + second, undefined, 404)
  await respond(eve, invite.id, 'accept', 404)
  await respond(alice, invite.id, 'accept', 403)
  await respond(bob, invite.id, 'withdraw', 403)
  await respond(bob, invite.id, 'decline')
  await respond(bob, invite.id, 'accept', 404)
  await api(bob, '/tasks/' + second, undefined, 404)
  const withdrawn = await send()
  await respond(alice, withdrawn.id, 'withdraw')
  await respond(bob, withdrawn.id, 'accept', 404)
  const pending = await send()
  await app.close()
  app = await build(root, tls)
  assert.equal((await home(bob)).invitations[0].id, pending.id)
  await respond(bob, pending.id)
  assert.equal((await api(bob, '/tasks/' + second)).task.id, second)
  await api(alice, '/invitations', direct, 409)
  await respond(bob, pending.id, 'accept', 404)
  const upgrade = await send({ ...direct, scope: 'project' })
  assert.equal((await send({ ...direct, scope: 'project', target: first })).id, upgrade.id)
  await respond(bob, upgrade.id)
  assert.equal((await api(bob, '/tasks/' + first)).projectAccess, true)
  await api(alice, '/tasks/' + first + '/people', { action: 'remove', person: '小桥', scope: 'project' })
  await api(bob, '/tasks/' + second, undefined, 404)
  const expired = await send()
  const db2 = store(root)
  db2.run('UPDATE tickets SET expires=0 WHERE key=?', expired.id)
  db2.db.close()
  await respond(bob, expired.id, 'accept', 404)
  assert.equal((await home(bob)).invitations.length, 0)
  const { id: team } = await api(alice, '/teams', { name: '测试开发' })
  const teamInvite = { ...direct, scope: 'team', target: team }
  const item = await send(teamInvite)
  await api(eve, '/teams/join', { code: item.id }, 403)
  await respond(bob, item.id)
  assert.equal((await home(bob)).teams[0].id, team)
  await api(alice, '/invitations', teamInvite, 409)
  await api(bob, '/teams/remove', { teamId: team, person: '小桥' })
  const again = await send(teamInvite)
  assert.notEqual(again.id, item.id)
  await respond(bob, again.id)
  const { code } = await api(alice, '/teams/invite', { teamId: team })
  await api(eve, '/teams/join', { code })
  assert.deepEqual((await home(alice)).recentPeople, ['Eve', '小桥'])
  await api(bob, '/invitations', { ...teamInvite, person: 'Eve' }, 403)
  await api(alice, '/teams/remove', { teamId: team, person: 'Eve' })
  const remove = await send({ ...teamInvite, person: 'Eve' })
  await api(alice, '/teams/remove', { teamId: team, person: '小桥' })
  await respond(eve, remove.id, 'accept', 404)
})
