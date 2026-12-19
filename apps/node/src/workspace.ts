import { basename, join, relative, resolve, sep } from 'node:path'
import { realpathSync, mkdirSync, statSync, existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Command, Workspace, Worktree, WorkInfo } from '../../../packages/protocol/index.ts'
import { git, repository, baseline, type LocalWorkspace } from './files.ts'

export function inspect(path: string) {
  const real = realpathSync(path)
  if (!statSync(real).isDirectory()) throw new Error('请选择目录')
  const root = repository(real)
  if (!root) return { root: real, base: '', dirty: false }
  return {
    root,
    base: baseline(root),
    dirty: !!git(root, 'status', '--porcelain', '--untracked-files=normal'),
  }
}
export function describe(w: LocalWorkspace): Workspace {
  if (!existsSync(w.path))
    return { id: w.id, project: w.project, alias: w.alias, base: '', missing: true }
  const info = inspect(w.path)
  return { id: w.id, alias: w.alias, project: w.project, base: info.base, dirty: info.dirty }
}
export function registerWorkspace(
  workspaces: LocalWorkspace[],
  path: string,
  project?: string,
  alias?: string,
) {
  const real = realpathSync(path)
  const old = workspaces.find((w) => w.path === real)
  if (old) {
    if (project && old.project !== project) throw new Error('这个目录已关联项目 ' + old.project)
    return old
  }
  const name = basename(real)
  if (!name) throw new Error('不能登记文件系统根目录')
  const existing = new Set(workspaces.map((w) => w.project))
  let label = project || name
  if (!project) for (let i = 2; existing.has(label); i++) label = name + ' (' + i + ')'
  const w = {
    id: randomUUID(),
    path: real,
    project: label,
    alias: alias || name,
    base: inspect(real).base,
  }
  workspaces.push(w)
  return w
}
export function overlaps(a: string, b: string) {
  return a === b || a.startsWith(b + sep) || b.startsWith(a + sep)
}

type TreeRow = {
  id: string
  task: string
  source: string
  path: string
  base: string
  alias: string
  active: number
}
export function workspaceManager(db: DatabaseSync, root: string) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS worktrees(id TEXT PRIMARY KEY,task TEXT,source TEXT,path TEXT,base TEXT,alias TEXT,active INTEGER)',
  )
  const locks = new Map<string, string>()
  const waiting = new Map<string, () => void>()
  const busy = (path: string) => [...locks.values()].some((held) => overlaps(held, path))
  function release(id: string) {
    locks.delete(id)
    for (const wake of waiting.values()) wake()
  }
  function cancel(id: string) {
    waiting.get(id)?.()
  }
  function tree(id: string) {
    return db.prepare('SELECT * FROM worktrees WHERE id=?').get(id) as TreeRow | undefined
  }
  function list(): Worktree[] {
    return (db.prepare('SELECT * FROM worktrees').all() as unknown as TreeRow[]).map((t) => ({
      id: t.id,
      taskId: t.task,
      base: t.base,
      alias: t.alias,
      active: !!t.active,
      dirty:
        !!git(t.path, 'status', '--porcelain', '--ignored') ||
        git(t.path, 'rev-parse', 'HEAD') !== t.base,
    }))
  }
  function remove(id: string) {
    const t = tree(id)
    if (!t || t.active) throw new Error('工作树仍在使用或不存在')
    if (list().find((x) => x.id === id)!.dirty)
      throw new Error('工作树有本地改动、忽略文件或新提交，保留目录')
    git(t.source, 'worktree', 'remove', t.path)
    db.prepare('DELETE FROM worktrees WHERE id=?').run(id)
  }
  async function acquire(
    cmd: Command,
    w: LocalWorkspace,
    stopped: () => boolean,
    pending: () => void,
  ): Promise<{ path: string; work: WorkInfo } | undefined> {
    const id = cmd.memberId
    const source = inspect(w.path)
    const existing = tree(id)
    if (existing)
      return {
        path: join(existing.path, relative(existing.source, w.path)),
        work: { mode: 'worktree', base: existing.base, dirty: false },
      }
    if (
      cmd.placement === 'worktree' ||
      (cmd.placement !== 'queue' && busy(source.root) && source.base)
    ) {
      const base = cmd.base || source.base
      if (!base || !/^[0-9a-f]{40,64}$/.test(base)) throw new Error('独立工作树需要 Git 基线提交')
      const dir = join(root, 'worktrees')
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const path = join(dir, id)
      if (!/^[a-z0-9-]+$/i.test(id)) throw new Error('工作树标识无效')
      const sub = relative(source.root, w.path)
      if (sub && git(source.root, 'ls-tree', '-d', base, '--', sub) === '')
        throw new Error('子目录不在所选提交中')
      git(source.root, 'worktree', 'add', '--detach', path, base)
      db.prepare('INSERT INTO worktrees VALUES(?,?,?,?,?,?,1)').run(
        id,
        cmd.taskId,
        source.root,
        path,
        base,
        w.alias,
      )
      return { path: join(path, sub), work: { mode: 'worktree', base, dirty: false } }
    }
    if (busy(source.root)) pending()
    while (busy(source.root)) {
      await new Promise<void>((resolve) => waiting.set(id, resolve))
      waiting.delete(id)
      if (stopped()) return
    }
    locks.set(id, source.root)
    const current = inspect(w.path)
    return { path: w.path, work: { mode: 'current', base: current.base, dirty: current.dirty } }
  }
  function retire(id: string) {
    db.prepare('UPDATE worktrees SET active=0 WHERE id=?').run(id)
  }
  return { acquire, release, cancel, retire, list, remove, busy }
}
