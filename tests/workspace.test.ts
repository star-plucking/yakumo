import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, symlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerWorkspace, workspaceManager, inspect, describe } from '../apps/node/src/workspace.ts'
import { git, type LocalWorkspace } from '../apps/node/src/files.ts'
import type { Command } from '../packages/protocol/index.ts'

test('目录复用、同名项目隔离、不同工作树并行，保留源修改', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'collab-worktrees-'))
  const db = new DatabaseSync(':memory:')
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true })
  })
  const repo = join(root, 'sample')
  execFileSync('scripts/sample.sh', [repo])
  const workspaces: LocalWorkspace[] = []
  const w = registerWorkspace(workspaces, repo)
  symlinkSync(repo, join(root, 'alias'))
  assert.equal(registerWorkspace(workspaces, join(root, 'alias')).id, w.id)
  const second = join(root, 'other', 'sample')
  mkdirSync(second, { recursive: true })
  assert.notEqual(registerWorkspace(workspaces, second).project, w.project)
  const original = readFileSync(join(repo, 'export.mjs'), 'utf8')
  writeFileSync(join(repo, 'export.mjs'), 'unsaved by owner')
  writeFileSync(join(repo, 'draft.txt'), 'leave me')
  const info = describe(w)
  assert.equal(info.dirty, true)
  assert.ok(!('path' in info))
  const manager = workspaceManager(db, root)
  const acquire = (memberId: string, ws = w) =>
    manager.acquire(
      { taskId: 'test', memberId, base: ws.base } as Command,
      ws,
      () => false,
      () => {},
    )
  const a = await acquire('a')
  assert.equal(a!.path, repo)
  const b = await acquire('b')
  assert.equal(b!.work.mode, 'worktree')
  assert.equal(inspect(b!.path).base, w.base)
  assert.equal(readFileSync(join(b!.path, 'export.mjs'), 'utf8'), original)
  assert.equal(git(b!.path, 'status', '--porcelain'), '')
  assert.throws(() => manager.remove('b'), /使用/)
  manager.retire('b')
  manager.remove('b')
  const c = await acquire('c')
  writeFileSync(join(c!.path, 'edit'), 'do not remove')
  manager.retire('c')
  assert.throws(() => manager.remove('c'), /改动/)
  assert.equal(readFileSync(join(repo, 'export.mjs'), 'utf8'), 'unsaved by owner')
  assert.equal(readFileSync(join(repo, 'draft.txt'), 'utf8'), 'leave me')
  const folder = registerWorkspace(workspaces, join(root, 'other'))
  const nested = workspaces[1]
  await acquire('plain', folder)
  let waiting = false
  const next = manager.acquire(
    { taskId: 'other', memberId: 'child' } as Command,
    nested,
    () => false,
    () => {
      waiting = true
    },
  )
  assert.ok(waiting)
  manager.release('plain')
  assert.equal((await next)!.path, second)
})

import { changes, makePatch } from '../apps/node/src/changes.ts'
test('仅把选定修改和新文件放入补丁，保留暂存区', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'collab-changes-'))
  t.after(() => rmSync(root, { recursive: true }))
  const a = join(root, 'a'),
    b = join(root, 'b')
  for (const dir of [a, b]) execFileSync('scripts/sample.sh', [dir])
  writeFileSync(join(a, 'README.md'), 'staged')
  git(a, 'add', 'README.md')
  writeFileSync(join(a, 'README.md'), 'final version')
  writeFileSync(join(a, '新样例.bin'), Buffer.from([0, 1, 255, 10]))
  writeFileSync(join(a, 'local.txt'), 'not selected')
  const status = git(a, 'status', '--porcelain')
  const files = changes(a)
  assert.deepEqual(files.tracked, ['README.md'])
  assert.equal(files.newFiles.length, 2)
  const output = makePatch(a, files.base, ['README.md', '新样例.bin'])
  execFileSync('git', ['apply', '-'], { input: output, cwd: b })
  assert.equal(readFileSync(join(b, 'README.md'), 'utf8'), 'final version')
  assert.deepEqual(readFileSync(join(b, '新样例.bin')), Buffer.from([0, 1, 255, 10]))
  assert.ok(!git(b, 'status', '--porcelain').includes('local.txt'))
  assert.equal(git(a, 'status', '--porcelain'), status)
  assert.equal(git(a, 'show', ':README.md'), 'staged')
  assert.throws(() => makePatch(a, 'stale', ['README.md']), /基线/)
  assert.throws(() => makePatch(a, files.base, ['../bad']), /变化/)
})
