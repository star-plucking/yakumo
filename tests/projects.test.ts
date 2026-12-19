import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Task, Member, Run } from '../packages/protocol/index.ts'
import { store } from '../apps/hub/src/store.ts'
import { createTeam } from '../apps/hub/src/teams.ts'
import { generalRoom } from '../apps/hub/src/general.ts'
import { projectOverview } from '../apps/hub/src/projects.ts'

test('项目工作台只汇总当前账号可见且未归档的房间，跨团队与项目分享独立生效', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sc-projects-'))
  const db = store(dir)
  t.after(() => {
    db.db.close()
    rmSync(dir, { recursive: true })
  })
  const owner = 'owner',
    guest = 'guest'
  const team = createTeam(db, owner, '研发组')
  db.run('INSERT INTO team_members VALUES(?,?)', team.id, guest)
  generalRoom(db, guest)
  const room: Task = {
    id: 'shared',
    owner,
    project: 'same',
    goal: 'goal',
    revision: 1,
    state: 'working',
    criteria: '',
    seq: 0,
    members: [],
    assignments: [],
    artifacts: [
      {
        id: 'file',
        name: 'shared.md',
        revision: 1,
        size: 9,
        kind: 'report',
        base: '',
        memberId: 'agent',
        runId: 'r',
        inputs: [],
        sha256: 'digest',
      },
    ],
  }
  db.save(room)
  db.save({ ...room, id: 'same-project' })
  db.save({ ...room, id: 'private', project: 'different' })
  db.save({ ...room, id: 'team', teamId: team.id })
  db.save({ ...room, id: 'mine', owner: guest })
  const visible = () =>
    projectOverview(db, guest)
      .map((r) => r.id)
      .sort()
  assert.deepEqual(visible(), ['mine', 'team'])
  db.run('INSERT INTO shares VALUES(?,?,?,?)', owner, 'same', 'shared', guest)
  assert.deepEqual(visible(), ['mine', 'shared', 'team'])
  db.run('INSERT INTO archives VALUES(?,?,?)', guest, 'team', Date.now())
  assert.deepEqual(visible(), ['mine', 'shared'])
  assert.ok(projectOverview(db, owner).some((r) => r.id === 'team'))
  db.run('DELETE FROM archives WHERE person=?', guest)
  db.run('DELETE FROM team_members WHERE team=? AND person=?', team.id, guest)
  db.run('UPDATE shares SET scope=? WHERE person=?', '', guest)
  assert.deepEqual(visible(), ['mine', 'same-project', 'shared'])
  db.run('DELETE FROM shares WHERE person=?', guest)
  assert.deepEqual(visible(), ['mine'])
  assert.deepEqual(projectOverview(db, 'outside'), [])
})

test('项目工作台只展示当前版本的在途或异常成员，保留产物版本，不下发命令和正文', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sc-task-summary-'))
  const db = store(dir)
  t.after(() => {
    db.db.close()
    rmSync(dir, { recursive: true })
  })
  const m: Member = {
    id: 'a',
    role: 'lead',
    agent: 'codex',
    nodeId: 'host',
    nodeName: '开发机',
    workspaceId: 'w',
    delivery: 'queue',
  }
  const room: Task = {
    id: 'work',
    owner: 'me',
    project: 'project',
    goal: 'private goal',
    revision: 2,
    state: 'working',
    criteria: '',
    seq: 0,
    members: [m, { ...m, id: 'b' }, { ...m, id: 'c' }, { ...m, id: 'd', binding: 'retired' }],
    assignments: [],
    artifacts: [
      {
        id: 'patch-id',
        name: 'change.patch',
        revision: 1,
        size: 88,
        kind: 'patch',
        base: '',
        memberId: 'a',
        runId: 'r',
        inputs: [],
        sha256: 'private-hash',
      },
    ],
  }
  db.save(room)
  let idx = 0
  function run(memberId: string, stage: Run['stage'], revision = 2) {
    const id = String(++idx)
    db.run(
      'INSERT INTO commands VALUES(?,?,?,?,?)',
      id,
      m.nodeId,
      room.id,
      '{"prompt":"private command"}',
      JSON.stringify({ id, memberId, revision, stage }),
    )
  }
  run('a', 'failed')
  run('a', 'completed')
  run('b', 'accepted')
  run('c', 'unknown', 1)
  run('d', 'failed')
  const [main] = projectOverview(db, 'me')
  assert.deepEqual(
    main.activity.map((a) => [a.stage, a.host]),
    [['accepted', '开发机']],
  )
  assert.doesNotMatch(JSON.stringify(main), /private/)
  assert.deepEqual(main.files, [
    { id: 'patch-id', name: 'change.patch', kind: 'patch', revision: 1, size: 88 },
  ])
  run('c', 'failed')
  assert.equal(projectOverview(db, 'me')[0].activity[0].stage, 'failed')
  db.save({
    ...room,
    state: 'review',
    proposal: { summary: '等待验收', artifacts: ['patch-id'], revision: 2 },
  })
  const [review] = projectOverview(db, 'me')
  assert.equal(review.summary, '等待验收')
  assert.deepEqual(review.activity, [])
})
