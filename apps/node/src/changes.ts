import { execFileSync, spawnSync } from 'node:child_process'
import { relative, resolve, sep } from 'node:path'
import { realpathSync } from 'node:fs'
import { inspect } from './workspace.ts'

export function changes(dir: string) {
  const { root, base } = inspect(dir)
  if (!base) throw new Error('没有可用的基线提交')
  const path = relative(root, dir) || '.'
  const files = (...args: string[]) =>
    execFileSync('git', ['--literal-pathspecs', ...args, '-z', '--', path], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter(Boolean)
  return {
    base,
    tracked: files('diff', '--no-renames', '--name-only', base),
    newFiles: files('ls-files', '--others', '--exclude-standard'),
  }
}
export function makePatch(dir: string, expected: string, paths: string[]) {
  const { root } = inspect(dir)
  const { base, tracked, newFiles } = changes(dir)
  if (base !== expected || !paths.length) throw new Error('基线改变或没有选择文件')
  const pieces: Buffer[] = []
  for (const path of new Set(paths)) {
    const full = resolve(root, path)
    if (!full.startsWith(root + sep) || (!tracked.includes(path) && !newFiles.includes(path)))
      throw new Error('文件状态已变化，请重新选择')
    const added = newFiles.includes(path)
    if (added && realpathSync(full) !== full) throw new Error('不打包未跟踪的符号链接')
    const args = added ? ['--no-index', '--', '/dev/null', path] : ['--no-renames', base, '--', path]
    const r = spawnSync('git', ['--literal-pathspecs', 'diff', '--no-ext-diff', '--binary', ...args], {
      cwd: root,
      maxBuffer: 64 * 1024 * 1024,
    })
    if (r.status !== (added ? 1 : 0)) throw new Error('无法导出所选文件的 Git 差异')
    pieces.push(r.stdout)
  }
  return Buffer.concat(pieces)
}
