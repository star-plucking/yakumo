import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hash, store } from '../apps/hub/src/store.ts'
import { rooms } from '../apps/hub/src/rooms.ts'
import { createTeam, inviteTeam, joinTeam, sharesFor } from '../apps/hub/src/teams.ts'
import { draftScope } from '../apps/hub/src/message-files.ts'
import { uploads } from '../apps/hub/src/uploads.ts'
import type { Command, Device } from '../packages/protocol/index.ts'

const owner = '小林',
  guest = '小桥',
  project = '研发'
const lead = { nodeId: 'dev', workspaceId: 'w', agent: 'codex' }
const message = { action: 'message', messageId: 'm1', text: '检查构建' }

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'yakumo-empty-room-'))
  const db = store(root)
  t.after(() => {
    db.db.close()
    rmSync(root, { recursive: true })
  })
  const service = rooms(db, () => true)
  const device: Device = {
    id: lead.nodeId,
    name: '开发机',
    online: true,
    enabled: true,
    version: 1,
    teamSharing: true,
    multiAgent: true,
    chatFiles: true,
    groupRouting: true,
    manager: 'dsh',
    workspaces: [{ id: 'w', alias: '源码', project, base: '' }],
    actions: [{ id: 'build', version: 'v1', workspaceId: 'w' }],
    runtimes: [
      { kind: 'codex', version: '1', delivery: 'steer' },
      { kind: 'claude', version: '1', delivery: 'queue' },
    ],
  }
  db.run('INSERT INTO devices VALUES(?,?,?,?)', device.id, owner, 'fixture', JSON.stringify(device))
  const teamId = createTeam(db, owner, '项目组').id
  joinTeam(db, guest, inviteTeam(db, owner, teamId).code)
  function share(team = teamId) {
    const [x] = sharesFor(
      db,
      owner,
      team,
      { project, workspaceId: 'w', agents: ['codex'], mode: 'work' },
      device,
    )
    db.run(
      'INSERT INTO team_shares VALUES(?,?,?,?,?,?,?,?,?)',
      x.id,
      team,
      owner,
      x.nodeId,
      x.workspaceId,
      x.agent,
      project,
      JSON.stringify(x),
      '',
    )
    return { ...lead, shareId: x.id }
  }
  function open(args: object, by = owner) {
    const { id } = db.transaction(() => service.create(by, { project, ...args }))
    const read = () => db.load(id)
    const events = () => db.events(id)
    const commands = () =>
      db.all<Command>('SELECT command AS data FROM commands WHERE task=? ORDER BY rowid', id)
    const apply = (data: object, actor = by) =>
      db.transaction(() => service.user(db.room(actor, id), { revision: 1, ...data }, actor))
    return { id, read, events, commands, apply }
  }
  return { db, teamId, open, share }
}

test('空团队群聊 · 无共享目录也能创建，成员先聊天，重试不重复发言', (t) => {
  const { db, teamId, open } = fixture(t)
  const args = { teamId, project: '团队交流', discussion: true, peers: [] }
  const room = open(args)
  assert.equal(room.read().awaitingFirstMessage, true)
  assert.equal(room.read().seq, 0)
  assert.deepEqual(room.events(), [])
  assert.deepEqual(room.commands(), [])
  assert.equal(db.visible(guest)[0].id, room.id)
  assert.throws(() => open(args, '外部成员'), { statusCode: 403 })
  assert.throws(() => open({ discussion: true, peers: [] }), { statusCode: 400 })
  assert.throws(() => room.apply(message, '外部成员'), { statusCode: 404 })
  const first = { ...message, targets: ['user:' + owner] }
  room.apply(first, guest)
  room.apply(first, guest)
  assert.equal(room.read().goal, message.text)
  assert.equal(room.read().awaitingFirstMessage, undefined)
  assert.deepEqual(
    room.events().map((e) => [e.kind, e.actor, e.text, e.mentions]),
    [['message', guest, message.text, [owner]]],
  )
  assert.deepEqual(room.commands(), [])
  room.apply({ action: 'end' })
  assert.equal(room.read().state, 'done')
  assert.throws(() => room.apply(message), { statusCode: 409 })
})

test('空群邀请 · 拒绝跨团队目标，邀请 AI 不运行，首条消息只唤醒一次', (t) => {
  const { db, teamId, open, share } = fixture(t)
  const other = share(createTeam(db, owner, '另一个团队').id)
  const peer = share()
  const room = open({ teamId, discussion: true, peers: [], goal: '  ' })
  assert.throws(() => room.apply({ action: 'add_peer', ...other }, guest), { statusCode: 403 })
  assert.throws(() => room.apply({ ...message, targets: ['share:' + other.shareId] }, guest), {
    statusCode: 403,
  })
  assert.deepEqual(room.events(), [])
  room.apply({ action: 'add_peer', ...peer }, guest)
  assert.deepEqual(
    room.events().map((e) => e.kind),
    ['join'],
  )
  assert.equal(room.read().awaitingFirstMessage, true)
  assert.deepEqual(room.commands(), [])
  room.apply(message, guest)
  room.apply(message, guest)
  assert.equal(room.commands().length, 1)
  assert.equal(room.commands()[0].team?.shareId, peer.shareId)
  assert.equal(room.commands()[0].sourceSeq, 2)
  assert.equal(room.read().goal, message.text)
})

test('空开发任务 · 仅房主可首发，分身与真实附件在首发时一起交给主控，重试不重复派工', (t) => {
  const { db, teamId, open, share } = fixture(t)
  const upload = uploads(db, db.root)
  const scope = draftScope(owner),
    bytes = Buffer.from('test report')
  const key = upload.start(scope, {
    name: 'report.txt',
    kind: 'file',
    base: '',
    size: bytes.length,
    sha256: hash(bytes),
  }).id
  upload.chunk(scope, key, 0, bytes)
  upload.finish(scope, key, (meta) => ({
    ...meta,
    id: key,
    memberId: owner,
    revision: 1,
    inputs: [],
    runId: '',
  }))
  const forks = [{ name: '复核', goal: '核对测试记录' }]
  const args = { teamId, ...share(), criteria: '补充测试', forks, goal: '' }
  assert.throws(() => open({ ...args, uploadIds: [key] }), /第一条消息/)
  const room = open(args)
  assert.equal(room.read().awaitingFirstMessage, true)
  assert.equal(room.read().members.length, 1)
  assert.deepEqual(room.read().pendingForks, forks)
  assert.deepEqual(room.commands(), [])
  assert.deepEqual(room.events(), [])
  assert.throws(() => room.apply(message, guest), { statusCode: 403 })
  assert.throws(() => room.apply({ ...message, uploadIds: ['missing'] }), { statusCode: 403 })
  assert.equal(room.read().awaitingFirstMessage, true)
  assert.deepEqual(room.commands(), [])
  const first = { ...message, uploadIds: [key] }
  room.apply(first)
  room.apply(first)
  const task = room.read()
  assert.equal(task.awaitingFirstMessage, undefined)
  assert.equal(task.pendingForks, undefined)
  assert.equal(task.goal, message.text)
  assert.equal(task.assignments.length, 1)
  assert.equal(task.assignments[0].goal, forks[0].goal)
  assert.equal(task.artifacts.length, 1)
  assert.deepEqual(
    room
      .events()
      .filter((e) => ['goal', 'message'].includes(e.kind))
      .map((e) => [e.actor, e.text, e.attachments]),
    [[owner, message.text, [task.artifacts[0].id]]],
  )
  const jobs = room.commands()
  assert.deepEqual(
    jobs.map((c) => c.role),
    ['lead', 'worker'],
  )
  assert.match(jobs[0].prompt, /补充测试/)
  assert.equal(jobs[0].attachments?.[0].sha256, hash(bytes))
  assert.equal(jobs[1].bot?.name, forks[0].name)
  assert.equal(jobs[1].bot?.temporary, true)
})

test('空单聊 · 首发前不运行，后续消息不改写首句', (t) => {
  const { open } = fixture(t)
  const room = open({ discussion: true, peers: [{ ...lead, agent: 'claude' }], direct: true })
  assert.deepEqual(room.events(), [])
  assert.deepEqual(room.commands(), [])
  room.apply(message)
  room.apply(message)
  assert.equal(room.commands().length, 1)
  assert.equal(room.commands()[0].agent, 'claude')
  assert.equal(room.commands()[0].sourceSeq, 1)
  room.apply({ ...message, messageId: 'm2', text: '只读检查' })
  assert.equal(room.read().goal, message.text)
  assert.deepEqual(
    room
      .events()
      .filter((e) => e.kind === 'message')
      .map((e) => e.text),
    [message.text, '只读检查'],
  )
})

test('群聊大总管 · 创建时没有待分发消息，首次发言才加入队列', (t) => {
  const { open } = fixture(t)
  const room = open({ discussion: true, peers: [lead, { ...lead, agent: 'claude' }], moderated: true })
  assert.deepEqual(room.read().moderator?.pending, [])
  assert.deepEqual(
    room.events().map((e) => e.kind),
    ['moderation'],
  )
  room.apply(message)
  room.apply(message)
  assert.deepEqual(room.read().moderator?.pending, [2])
  assert.deepEqual(room.commands(), [])
})

test('关闭未开始的单聊和开发任务 · 无启动或停止命令，不可重新唤起', (t) => {
  const { open } = fixture(t)
  const chat = open({ discussion: true, peers: [lead], direct: true })
  const task = open(lead)
  chat.apply({ action: 'end' })
  task.apply({ action: 'cancel' })
  assert.equal(chat.read().state, 'done')
  assert.equal(task.read().state, 'cancelled')
  for (const room of [chat, task]) {
    assert.deepEqual(room.commands(), [])
    assert.throws(() => room.apply(message), { statusCode: 409 })
  }
})

test('空任务的登记动作需单独确认，普通发言不能触发', (t) => {
  const { open } = fixture(t)
  const room = open({ ...lead, agent: 'action', actionId: 'build', version: 'v1' })
  assert.throws(() => room.apply(message), /登记动作/)
  assert.deepEqual(room.commands(), [])
  room.apply({ action: 'start_action' })
  assert.equal(room.commands().length, 1)
  assert.equal(room.commands()[0].action?.id, 'build')
  assert.equal(room.read().awaitingFirstMessage, undefined)
})

test('空任务创建前检查分身重名、主控类型和团队授权', (t) => {
  const { db, teamId, open, share } = fixture(t)
  const fork = { name: '测试', goal: '检查日志' }
  assert.throws(() => open({ ...lead, forks: [fork, fork] }), { statusCode: 409 })
  assert.throws(() => open({ ...lead, agent: 'claude', forks: [fork] }), { statusCode: 403 })
  const peer = share()
  assert.throws(() => open({ teamId, ...peer, forks: [fork] }, guest), { statusCode: 403 })
  assert.deepEqual(db.visible(guest), [])
  assert.deepEqual(db.visible(owner), [])
})

test('任务创建后撤回共享 · 首发时复核权限，不留下指令或目标', (t) => {
  const { db, teamId, open, share } = fixture(t)
  const peer = share()
  const room = open({ teamId, ...peer }, guest)
  db.run('DELETE FROM team_shares WHERE id=?', peer.shareId)
  assert.throws(() => room.apply(message), { statusCode: 403 })
  assert.equal(room.read().awaitingFirstMessage, true)
  assert.deepEqual(room.commands(), [])
  assert.deepEqual(room.events(), [])
})
