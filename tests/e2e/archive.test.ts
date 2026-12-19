import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { store } from '../../apps/hub/src/store.ts'
import { build } from '../../apps/hub/src/server.ts'
import { generalRoom, overview } from '../../apps/hub/src/general.ts'
import { createTeam } from '../../apps/hub/src/teams.ts'
import type { Task } from '../../packages/protocol/index.ts'

test('个人归档 · 团队隔离、消息提醒、重启恢复与权限收回', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sc-archive-')),
    tls = join(root, 'tls')
  execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
  const s = store(root)
  const auth = new Map(
    ['alice', 'bob', 'other'].map((name) => {
      s.createUser(name)
      return [name, 'collab=' + s.createSession(name, 1)]
    }),
  )
  const team = createTeam(s, 'alice', 'Team')
  s.run('INSERT INTO team_members VALUES(?,?)', team.id, 'bob')
  const general = generalRoom(s, 'bob')
  const chat: Task = {
    id: 'chat',
    owner: 'alice',
    teamId: team.id,
    project: 'Shared',
    goal: '测试',
    criteria: '',
    discussion: true,
    state: 'working',
    revision: 1,
    seq: 0,
    members: [],
    artifacts: [],
    assignments: [],
  }
  s.event(chat, 'goal', 'alice', chat.goal)
  const closed: Task = {
    ...chat,
    id: 'closed',
    owner: 'bob',
    teamId: undefined,
    discussion: undefined,
    state: 'done',
    seq: 0,
  }
  s.event(closed, 'done', 'bob', '完成')
  let app = await build(root, tls)
  t.after(async () => {
    await app.close()
    s.db.close()
    rmSync(root, { recursive: true })
  })
  async function api(who: string, path: string, body?: object, status = 200) {
    const result = await app.inject({
      method: body ? 'POST' : 'GET',
      url: '/api/' + path,
      headers: { cookie: auth.get(who) ?? '' },
      payload: body,
    })
    assert.equal(result.statusCode, status, result.body.slice(0, 140))
    return result.json()
  }
  const saved = async (who: string, id = 'chat') =>
    (await api(who, 'home')).tasks.find((x: Task) => x.id === id)
  const archive = 'tasks/chat/archive'
  await api('', 'tasks/chat/archive', { archived: true }, 401)
  await api('other', archive, { archived: true }, 404)
  await api('bob', 'tasks/' + general.id + '/archive', { archived: true }, 409)
  await api('bob', archive, { archived: 'true' }, 400)
  const before = await api('alice', 'tasks/chat')
  const first = await api('bob', archive, { archived: true, person: 'alice' })
  assert.ok(first.archivedAt > 0)
  assert.deepEqual(await api('bob', archive, { archived: true }), first)
  assert.equal((await saved('bob')).archivedAt, first.archivedAt)
  assert.equal((await saved('alice')).archivedAt, undefined)
  assert.deepEqual(await api('alice', 'tasks/chat'), before)
  assert.ok(!overview(s, general, 1).tasks.some((x) => x.id === chat.id))
  await api('alice', 'tasks/chat/actions', {
    action: 'message',
    messageId: 'note',
    targets: ['user:bob'],
    revision: 1,
    text: '提醒',
  })
  await app.close()
  app = await build(root, tls)
  const after = await saved('bob')
  assert.equal(after.mentionCount, 1)
  assert.equal(after.archivedAt, first.archivedAt)
  assert.equal((await api('bob', 'tasks/chat')).task.state, 'working')
  await api('bob', archive, { archived: false })
  await api('bob', archive, { archived: false })
  assert.equal((await saved('bob')).archivedAt, undefined)
  assert.ok(overview(s, general, 1).tasks.some((x) => x.id === chat.id))
  assert.equal((await saved('bob')).mentionCount, 1)
  await api('bob', 'tasks/closed/archive', { archived: true })
  assert.ok((await saved('bob', 'closed')).archivedAt)
  assert.deepEqual(s.load('closed'), JSON.parse(JSON.stringify(closed)))
  await api('bob', archive, { archived: true })
  s.run('DELETE FROM team_members WHERE team=? AND person=?', team.id, 'bob')
  assert.equal(await saved('bob'), undefined)
  await api('bob', archive, { archived: false }, 404)
  await api('bob', 'tasks/chat', undefined, 404)
})
