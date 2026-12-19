import assert from 'node:assert/strict'
import { test } from 'node:test'
import { teamFolders } from '../apps/web/src/team-directory.ts'
import type { Team, TeamTarget } from '../packages/protocol/index.ts'

const base: TeamTarget = {
  shareId: 's1',
  teamId: 't1',
  owner: 'zx',
  nodeId: 'n1',
  nodeName: '开发机',
  workspaceId: 'w1',
  alias: '固件',
  project: '机器人',
  agent: 'codex',
  delivery: 'steer',
  mode: 'work',
  base: '',
}
const team: Team = {
  id: 't1',
  name: '协作组',
  creator: 'zx',
  people: ['zx', '林'],
  projects: ['机器人', '图像'],
  targets: [
    base,
    { ...base, shareId: 's2', agent: 'claude', botId: 'b1', botName: '复核员', mode: 'peer' },
    { ...base, shareId: 's3', nodeId: 'n2', nodeName: '笔记本', blocked: '主机离线' },
    { ...base, shareId: 's4', owner: '林', nodeId: 'n3' },
    { ...base, shareId: 's5', workspaceId: 'w2', alias: '固件' },
    { ...base, shareId: 's6', project: '图像' },
    { ...base, shareId: 's7', teamId: 't2', alias: '其他团队' },
  ],
}

test('shared folders group agents by team project, owner, host and workspace, even with identical aliases', () => {
  const groups = teamFolders(team)
  assert.deepEqual(
    groups.map((g) => [g.project, g.folders.length]),
    [
      ['机器人', 4],
      ['图像', 1],
    ],
  )
  const folders = groups[0].folders
  assert.deepEqual(
    folders.map((f) => f.count),
    [2, 0, 1, 1],
  )
  assert.equal(folders[1].targets[0].blocked, '主机离线')
  assert.deepEqual(
    folders[0].targets.map((t) => [t.shareId, t.mode]),
    [
      ['s1', 'work'],
      ['s2', 'peer'],
    ],
  )
})

test('folder search matches the host, owner, alias, project, role or its real client, keeping the full folder', () => {
  const ids = (query: string, project = '') =>
    teamFolders(team, project, query).flatMap((g) =>
      g.folders.flatMap((f) => f.targets.map((t) => t.shareId)),
    )
  assert.deepEqual(ids('  clauDE  '), ['s1', 's2'])
  assert.deepEqual(ids('复核员'), ['s1', 's2'])
  assert.deepEqual(ids('笔记本'), ['s3'])
  assert.deepEqual(ids('林'), ['s4'])
  assert.deepEqual(ids('图像'), ['s6'])
  assert.deepEqual(ids('固件', '图像'), ['s6'])
  assert.deepEqual(ids('其他团队'), [])
  assert.deepEqual(ids('复核员', '图像'), [])
})

test('revoked shares disappear with their folder on the next update', () => {
  assert.deepEqual(teamFolders({ ...team, targets: [base] })[0].folders[0].targets, [base])
  assert.deepEqual(teamFolders({ ...team, targets: [] }), [])
})

test('folder search combines terms across labels without depending on order or spacing', () => {
  const ids = (query: string, project = '') =>
    teamFolders(team, project, query).flatMap((g) =>
      g.folders.flatMap((f) => f.targets.map((t) => t.shareId)),
    )
  assert.deepEqual(ids('  复核员　开发机  CLAUDE  '), ['s1', 's2'])
  assert.deepEqual(ids('开发机 Claude 复核员', '机器人'), ['s1', 's2'])
  assert.deepEqual(ids('复核员 笔记本'), [])
  assert.deepEqual(ids('开发机 Claude', '图像'), [])
})
