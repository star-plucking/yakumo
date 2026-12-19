import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chatRoster, type Target } from '../apps/web/src/catalog.ts'

const base = {
  owner: '小林',
  project: '控制系统',
  nodeName: '开发机',
  nodeId: 'pc',
  workspaceId: 'ws',
  alias: '固件',
  agent: 'codex',
  base: '',
} as const
const role = { ...base, botName: '复核员', botId: 'review' }
const remote = { ...base, nodeId: 'laptop', nodeName: '笔记本' }
const offline = { ...remote, blocked: '离线', agent: 'claude' } as const
const choices: Target[] = [offline, base, role, remote]

test('群聊名单按最近邀请排序，离线置后，不重复列出同一个角色', () => {
  const home = { recentAgents: [offline, { ...base, session: true }, role, remote] }
  const { rows, keys } = chatRoster(home, '', base.project, choices, '')
  assert.deepEqual(rows, [role, remote, base, offline])
  assert.equal(keys.size, 2)
  assert.deepEqual(choices, [offline, base, role, remote])
})

test('群聊名单只标记当前项目和团队的最近成员，支持角色、主机、目录组合搜索', () => {
  const home = { recentAgents: [{ ...base, project: '其他项目' }, { ...remote, teamId: 'team' }, role] }
  const pick = (query: string) => chatRoster(home, undefined, base.project, choices, query)
  assert.equal(pick('').keys.size, 1)
  assert.deepEqual(pick(' 复核员  开发机 codEX 固件 ').rows, [role])
  assert.deepEqual(pick('笔记本 复核员').rows, [])
  assert.deepEqual(pick('笔记本 codex').rows, [remote])
  assert.deepEqual(chatRoster(home, undefined, base.project, [base], '').rows, [base])
})
