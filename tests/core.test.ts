import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync, execFileSync } from 'node:child_process'
import { authorize, type Config } from '../apps/node/src/client.ts'
import { baseline, digest, applyPatch, localFile } from '../apps/node/src/files.ts'
import type { Artifact, Command, Device, TeamShare } from '../packages/protocol/index.ts'
import { store } from '../apps/hub/src/store.ts'
import { rooms } from '../apps/hub/src/rooms.ts'

for (const kind of ['codex', 'dsh', 'antigravity'])
  test('离线回放 ' + kind + ' 的真实事件顺序', () => {
    const { events, access } = JSON.parse(
      readFileSync('tests/fixtures/' + kind + '/events.json', 'utf8'),
    )
    const codex = kind === 'codex'
    assert.equal(access.verification, codex ? 'confirmed' : 'requested')
    let busy = false,
      output = false,
      count = 0
    assert.equal(events[0][0], 'initialize')
    assert.equal(events[1][0], codex ? 'thread/start' : 'session/new')
    for (const [name, value] of events) {
      if (name === (codex ? 'turn/start' : 'session/prompt')) {
        assert.ok(!busy)
        busy = true
        output = false
      }
      if (value === (codex ? 'agentMessage' : 'agent_message_chunk')) {
        assert.ok(busy)
        output = true
      }
      if (name === (codex ? 'turn/completed' : 'session/prompt/result')) {
        assert.ok(output && busy)
        assert.equal(value, codex ? 'completed' : 'end_turn')
        busy = false
        count++
      }
    }
    assert.equal(count, 3)
    assert.equal(events.at(-1)[0], codex ? 'thread/unsubscribe' : 'session/close')
  })

test('执行机只接受明确授权的主体、项目、客户端和策略版本', () => {
  const cfg: Config = {
    id: 'n',
    url: 'https://localhost',
    enabled: true,
    version: 3,
    secret: 'unused',
    owner: 'one',
    agents: ['dsh'],
    workspaces: [{ id: 'w', project: 'p', alias: 'sample', path: '/tmp', base: '' }],
  }
  const command = {
    nodeId: 'n',
    principalId: 'one',
    policyVersion: 3,
    workspaceId: 'w',
    project: 'p',
    agent: 'dsh',
  } as Command
  assert.equal(authorize(cfg, command).id, 'w')
  for (const change of [
    { nodeId: 'z' },
    { principalId: 'two' },
    { policyVersion: 2 },
    { project: 'z' },
    { workspaceId: 'z' },
    { agent: 'codex' as const },
  ]) {
    assert.throws(() => authorize(cfg, { ...command, ...change }), /授权/)
  }
  assert.throws(() => authorize({ ...cfg, enabled: false }, command), /授权/)
})
test('团队共享按团队、项目、设备、目录、客户端和角色复核', () => {
  const cfg: Config = {
    id: 'n',
    owner: 'owner',
    secret: 'fixture',
    enabled: true,
    url: 'https://localhost',
    version: 2,
    agents: ['codex', 'claude'],
    workspaces: [{ id: 'w', project: 'local', alias: 'workspace', base: '', path: '/tmp' }],
  }
  const share: TeamShare = {
    id: 'one',
    teamId: 'team',
    version: 2,
    project: 'project',
    localProject: 'local',
    owner: 'owner',
    agent: 'codex',
    nodeId: 'n',
    workspaceId: 'w',
    mode: 'peer',
  }
  const cmd = {
    role: 'peer',
    team: { id: 'team', shareId: 'one', project: 'project' },
    workspaceId: 'w',
    nodeId: 'n',
    agent: 'codex',
    principalId: 'other',
    policyVersion: 2,
    project: 'local',
    inputs: [],
  } as unknown as Command
  assert.equal(authorize(cfg, cmd, undefined, share).id, 'w')
  assert.throws(() => authorize(cfg, cmd))
  for (const change of [
    { id: 'two' },
    { project: 'different' },
    { teamId: 'new' },
    { owner: 'other' },
    { nodeId: 'new' },
    { workspaceId: 'new' },
    { version: 1 },
    { localProject: 'different' },
    { agent: 'claude' as const },
  ])
    assert.throws(() => authorize(cfg, cmd, undefined, { ...share, ...change }))
  assert.throws(() => authorize({ ...cfg, paused: true }, cmd, undefined, share))
  for (const role of ['worker', 'lead'] as const) {
    assert.throws(() => authorize(cfg, { ...cmd, role }, undefined, share))
    assert.equal(authorize(cfg, { ...cmd, role }, undefined, { ...share, mode: 'work' }).id, 'w')
  }
  assert.throws(() => authorize(cfg, { ...cmd, general: true }, undefined, share))
  assert.throws(() => authorize(cfg, { ...cmd, inputs: [{} as Artifact] }, undefined, share))
})
test('故障基线可复现，摘要、基线冲突和越界文件在应用前拦截', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'collab-files-'))
  t.after(() => rmSync(root, { recursive: true }))
  const dir = join(root, 'project'),
    work = join(root, 'work'),
    path = join(root, 'a.patch')
  execFileSync('scripts/sample.sh', [dir])
  const result = spawnSync(process.execPath, ['--test', 'test.mjs'], {
    cwd: dir,
    env: { ...process.env, NODE_TEST_CONTEXT: undefined },
  })
  assert.equal(result.status, 1)
  writeFileSync(path, 'sample')
  symlinkSync(path, join(dir, 'link'))
  assert.throws(() => localFile(dir, 'link'), /工作区/)
  const patch = { base: 'old', sha256: digest(readFileSync(path)) } as Artifact
  assert.throws(() => applyPatch(dir, work, patch, path), /基线冲突/)
  patch.base = baseline(dir)
  writeFileSync(path, 'tampered')
  assert.throws(() => applyPatch(dir, work, patch, path), /摘要不匹配/)
  assert.equal(existsSync(work), false)
})

test('房间消息只唤醒指定对象，限制连续唤醒，事务可回滚', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'collab-room-'))
  const s = store(root)
  t.after(() => {
    s.db.close()
    rmSync(root, { recursive: true })
  })
  const r = rooms(s, () => true)
  const devices = ['codex', 'dsh'].map((kind): Device => ({
    id: kind,
    name: kind,
    version: 1,
    enabled: true,
    online: true,
    workspaces: [{ id: kind, base: '', alias: kind, project: 'CSV' }],
    runtimes: [{ kind: kind as 'codex' | 'dsh', version: '1', delivery: 'queue' }],
  }))
  for (const d of devices)
    s.run('INSERT INTO devices VALUES(?,?,?,?)', d.id, 'one', d.id, JSON.stringify(d))
  const { id } = r.create('one', {
    goal: 'sample',
    project: 'CSV',
    nodeId: 'codex',
    agent: 'codex',
    workspaceId: 'codex',
  })
  const latest = () => s.all<Command>('SELECT command AS data FROM commands ORDER BY rowid DESC')[0]
  const first = latest()
  const tool = (name: string, args: object) =>
    s.transaction(() =>
      r.tool(
        devices.find((d) => d.id === latest().nodeId)!,
        latest().commandId,
        name,
        { ...args },
      ),
    )
  tool('send_message', { text: 'progress' })
  assert.equal(latest().commandId, first.commandId)
  assert.throws(() =>
    tool('delegate', {
      nodeId: 'dsh',
      agent: 'dsh',
      workspaceId: 'dsh',
      inputs: ['missing'],
      goal: 'x',
    }),
  )
  assert.equal(s.room('one', id).members.length, 1)
  tool('delegate', { nodeId: 'dsh', agent: 'dsh', workspaceId: 'dsh', inputs: [], goal: 'text' })
  const m = latest().memberId
  assert.throws(() => tool('list_agents', {}), /主 Agent/)
  for (let n = 1; n <= 6; n++) {
    const target = n % 2 === 1 ? first.memberId : m
    assert.equal(latest().depth, n)
    tool('send_message', { target, text: 'ask' })
  }
  const task = s.room('one', id)
  assert.equal(task.state, 'waiting')
  assert.equal(s.runs(id).length, 7)
  r.user(task, { action: 'message', target: m, messageId: 'restart', text: 'continue', revision: 1 })
  assert.equal(latest().depth, 0)
  assert.equal(latest().memberId, m)
  assert.equal(s.room('one', id).state, 'working')
})
