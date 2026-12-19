import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverNative, resolveNative } from '../apps/node/src/native-skills.ts'
import { catalogFor, nativeSelection } from '../apps/hub/src/native-skills.ts'
import { authorize, type Config } from '../apps/node/src/client.ts'
import {
  approvedTurn,
  type Device,
  type Command,
  type Member,
  type Task,
  type TeamShare,
} from '../packages/protocol/index.ts'

test('本机 Skill · 原生选择、复用方法、项目边界、禁用项、版本和路径隔离', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'collab-inventory-'))
  t.after(() => rmSync(home, { recursive: true }))
  const spaces = ['one', 'two'].map((id) => ({
    id,
    alias: id,
    project: id,
    path: join(home, id),
    base: '',
  }))
  spaces.forEach((w) => mkdirSync(w.path))
  function create(dir: string, name: string) {
    mkdirSync(dir, { recursive: true })
    const path = join(dir, 'SKILL.md')
    writeFileSync(path, '---\nname: ' + name + '\n---\nMETHOD_ONLY_' + name)
    return path
  }
  const easy = create(join(home, '.codex/skills/easyeda-api'), 'easyeda-api')
  const word = create(join(home, '.codex/plugins/doc'), 'documents')
  const sheet = create(join(home, '.codex/plugins/sheet'), 'spreadsheets')
  const hidden = create(join(home, '.agents/skills/hidden'), 'hidden')
  const only = create(join(spaces[0].path, '.agents/skills/only'), 'only')
  create(join(home, '.claude/skills/local'), 'claude-skill')
  symlinkSync(join(home, '.claude/skills/local'), join(spaces[0].path, '.agents/skills/outside'))
  const inv = await discoverNative(spaces, home, async (cwds) =>
    cwds.map((cwd) => ({
      cwd,
      skills: [
        { name: 'easyeda-api', scope: 'user', enabled: true, path: easy },
        { name: 'documents:documents', scope: 'user', enabled: true, path: word, pluginId: 'doc' },
        {
          name: 'spreadsheets:Spreadsheets',
          scope: 'user',
          enabled: true,
          path: sheet,
          pluginId: 'sheet',
        },
        { name: 'hidden', scope: 'user', enabled: false, path: hidden },
      ],
    })),
  )
  const d: Device = {
    id: 'local',
    name: 'test',
    version: 1,
    online: true,
    runtimes: [],
    enabled: true,
    workspaces: spaces,
    chatPermissions: true,
  }
  d.nativeSkills = catalogFor(d, [...inv.values()])
  assert.ok(!JSON.stringify(d.nativeSkills).includes(home))
  assert.ok(!JSON.stringify(d.nativeSkills).includes('METHOD_ONLY_'))
  const one = d.nativeSkills.filter((x) => x.workspaceId === 'one')
  assert.equal(one.length, 5)
  assert.equal(d.nativeSkills.filter((x) => x.workspaceId === 'two').length, 4)
  assert.deepEqual(
    one.slice(0, 3).map((x) => x.label),
    ['EasyEDA · 嘉立创EDA', 'Word 文档', 'Excel 表格'],
  )
  assert.ok(!d.nativeSkills.some((x) => x.name === 'hidden'))
  const refs = nativeSelection(d, 'one', [one[0].id, one[0].id])!
  assert.equal(refs.length, 1)
  assert.throws(() => nativeSelection(d, 'two', [one[0].id]), /工作区/)
  assert.throws(() => resolveNative(inv, 'two', 'codex', refs, true), /当前目录/)
  const direct = resolveNative(inv, 'one', 'codex', refs, true)
  assert.deepEqual(direct.native, [{ type: 'skill', name: 'easyeda-api', path: easy }])
  const other = resolveNative(inv, 'one', 'antigravity', refs, true)
  assert.ok(!other.native.length && other.prefix.includes(easy))
  const discussion = resolveNative(inv, 'one', 'codex', refs, false)
  assert.ok(
    !discussion.native.length &&
      !discussion.prefix.includes(home) &&
      discussion.prefix.includes('METHOD_ONLY_easyeda-api'),
  )
  writeFileSync(easy, 'new')
  assert.throws(() => resolveNative(inv, 'one', 'codex', refs, true), /已改变/)
  rmSync(only)
  assert.throws(
    () => resolveNative(inv, 'one', 'codex', [one.find((x) => x.name === 'only')!], true),
    /已移除/,
  )
})

test('本机独立校验执行主体，禁止越过团队仅交流、插话、旧授权和自动转述', () => {
  const cfg = {
    id: 'd',
    version: 1,
    owner: 'host',
    enabled: true,
    agents: ['codex'],
    workspaces: [{ id: 'w', project: 'p' }],
  } as Config
  const share: TeamShare = {
    id: 's',
    teamId: 't',
    project: 'p',
    owner: 'host',
    nodeId: 'd',
    workspaceId: 'w',
    version: 1,
    localProject: 'p',
    agent: 'codex',
    mode: 'work',
  }
  const cmd = {
    role: 'peer',
    agent: 'codex',
    nodeId: 'd',
    project: 'p',
    workspaceId: 'w',
    team: { shareId: 's', id: 't', project: 'p' },
    principalId: 'other',
    type: 'run.start',
    policyVersion: 1,
    depth: 0,
    steer: false,
    sourceSeq: 5,
    execution: { scope: 'room', by: 'host', grantId: 'g' },
    inputs: [],
  } as unknown as Command
  assert.equal(authorize(cfg, cmd, undefined, share).id, 'w')
  assert.throws(() => authorize(cfg, cmd, undefined, { ...share, mode: 'peer' }))
  for (const patch of [
    { execution: { scope: 'once', by: 'other' } },
    { execution: { scope: 'room', by: 'host' } },
    { steer: true },
    { depth: 1 },
    { role: 'worker' },
    { review: { round: 1, patch: false } },
    { type: 'run.stop' },
  ]) {
    assert.throws(() => authorize(cfg, { ...cmd, ...patch } as Command, undefined, share))
  }
  const m = {
    id: 'm',
    sponsor: 'host',
    role: 'peer',
    chatGrant: { id: 'g', since: 4, version: 1 },
  } as Member
  const t = { discussion: true, owner: 'other' } as Task
  assert.ok(approvedTurn(t, m, cmd))
  assert.ok(!approvedTurn(t, m, { ...cmd, sourceSeq: 3 }))
  assert.ok(!approvedTurn(t, { ...m, chatGrant: undefined }, cmd))
  assert.ok(!approvedTurn(t, { ...m, revokedThrough: 5 }, cmd))
  assert.ok(!approvedTurn(t, { ...m, chatGrant: { id: 'new', since: 4, version: 1 } }, cmd))
})
