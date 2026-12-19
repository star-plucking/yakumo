import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { store } from '../apps/hub/src/store.ts'
import { rooms } from '../apps/hub/src/rooms.ts'
import { contacts } from '../apps/hub/src/contacts.ts'
import { invitations } from '../apps/hub/src/invitations.ts'
import { createTeam, inviteTeam, joinTeam, sharesFor } from '../apps/hub/src/teams.ts'
import { invite } from '../apps/hub/src/invites.ts'
import { saveBot } from '../apps/hub/src/bots.ts'
import type { Device } from '../packages/protocol/index.ts'

test('最近 AI · 分账号和项目，固定角色去重，临时分身不记，已有会话只生成新码', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'recent-ai-'))
  let db = store(root)
  t.after(() => {
    db.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const room = rooms(db, () => true)
  const owner = 'owner',
    other = 'other',
    project = 'project'
  db.createUser(owner)
  db.createUser(other)
  const d: Device = {
    id: 'dev',
    name: 'PC',
    version: 1,
    enabled: true,
    online: true,
    multiAgent: true,
    teamSharing: true,
    workspaces: [
      { id: 'w', project, alias: 'repo', base: '' },
      { id: 'next', project: 'same-name', alias: 'repo', base: '' },
    ],
    runtimes: [{ kind: 'codex', delivery: 'steer', version: '1' }],
  }
  db.run('INSERT INTO devices VALUES(?,?,?,?)', d.id, owner, 'fixture', JSON.stringify(d))
  const target = { agent: 'codex', nodeId: d.id, workspaceId: 'w' }
  const bot = saveBot(db, owner, [d], { ...target, name: '检查员', duty: '测试' })
  const old = room.create(owner, {
    project,
    discussion: true,
    peers: [target, { ...target, botId: bot.id }, { ...target, fork: { name: '临时', goal: '提问' } }],
  })
  const current = () => contacts(db, owner).recentAgents
  assert.equal(current().length, 2)
  assert.equal(current()[0].botId, bot.id)
  const next = room.create(owner, { project, discussion: true, direct: true, peers: [target] })
  assert.equal(current().length, 2)
  assert.equal(current()[0].botId, undefined)
  const r = db.load(next.id)
  room.user(r, { action: 'add_peer', revision: 1, ...target, botId: bot.id })
  assert.equal(current()[0].botId, bot.id)
  assert.equal(db.runs(next.id).length, 0)
  const a = invite(db, r, target, owner),
    b = invite(db, r, target, owner)
  assert.notEqual(a.code, b.code)
  assert.equal(current().filter((x) => x.session).length, 1)
  assert(!JSON.stringify(current()).includes(b.code))
  assert.deepEqual(contacts(db, other).recentAgents, [])
  const { id: teamId } = createTeam(db, owner, 'A')
  joinTeam(db, other, inviteTeam(db, owner, teamId).code)
  const [share] = sharesFor(
    db,
    owner,
    teamId,
    { ...target, agents: ['codex'], project, mode: 'work' },
    d,
  )
  db.run(
    'INSERT INTO team_shares VALUES(?,?,?,?,?,?,?,?,?)',
    share.id,
    teamId,
    owner,
    d.id,
    'w',
    'codex',
    project,
    JSON.stringify(share),
    '',
  )
  const teamChat = room.create(owner, { teamId, project, discussion: true, peers: [] })
  const add = { ...target, action: 'add_peer', revision: 1, shareId: share.id }
  room.user(db.load(teamChat.id), add, other)
  assert.equal(contacts(db, other).recentAgents[0].shareId, share.id)
  assert(!current().some((x) => x.shareId === share.id))
  db.run('DELETE FROM team_shares WHERE id=?', share.id)
  assert.deepEqual(contacts(db, other).recentAgents, [])
  const chat = room.create(other, { teamId, project, discussion: true, peers: [] })
  assert.throws(() => room.user(db.load(chat.id), add, other), /未共享/)
  db.run('DELETE FROM team_members WHERE team=? AND person=?', teamId, other)
  assert.deepEqual(contacts(db, other).recentAgents, [])
  db.db.close()
  db = store(root)
  assert.equal(current().length, 3)
  assert.equal(db.load(old.id).members.length, 3)
})

test('升级只恢复有记录的最近成员，重新启动不会再次导入或发邀请', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'recent-upgrade-'))
  let db = store(root)
  t.after(() => {
    db.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  db.createUser('甲')
  db.createUser('乙')
  db.createUser('丙')
  const { id: teamId } = createTeam(db, '甲', '团队')
  const chat = rooms(db, () => true).create('甲', {
    teamId,
    project: '项目',
    discussion: true,
    peers: [],
  })
  const room = db.load(chat.id)
  db.event(room, 'people', 'system', '乙 已加入房间')
  db.run("INSERT INTO tickets VALUES('old','甲','项目',?,?,'丙',0)", chat.id, chat.id)
  db.run("INSERT INTO invites VALUES('unused','甲',?,'电脑','codex','目录',0)", chat.id)
  db.db.exec(
    'DROP TRIGGER clear_room_invite;DROP TRIGGER clear_team_invite;DROP TABLE invite_inbox;DROP TABLE recent_people;DROP TABLE recent_agents;',
  )
  db.db.close()
  db = store(root)
  assert.deepEqual(contacts(db, '甲').recentPeople, ['丙', '乙'])
  assert.deepEqual(contacts(db, '甲').recentAgents, [
    { teamId, project: '项目', nodeId: '电脑', workspaceId: '目录', agent: 'codex', session: true },
  ])
  assert.deepEqual(invitations(db, '丙'), [])
  assert.equal(db.canRead('乙', room), false)
  db.run("DELETE FROM recent_people WHERE person='乙'")
  db.db.close()
  db = store(root)
  assert.deepEqual(contacts(db, '甲').recentPeople, ['丙'])
})
