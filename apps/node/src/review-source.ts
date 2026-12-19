import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { inspect } from './workspace.ts'
import { scopedPath } from './directories.ts'

export function reviewSources(dir: string, a: { query?: string; path?: string }) {
  const { base } = inspect(dir)
  if (!base) throw new Error('请选择 Git 工作区，其他目录可以通过浏览器选择文件或粘贴代码')
  const query = a.query?.trim().toLowerCase() ?? ''
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'],
    { cwd: dir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  )
    .split('\0')
    .filter(Boolean)
  if (a.path) {
    if (!files.includes(a.path)) throw new Error('文件未登记或已改变')
    const p = scopedPath(dir, a.path)
    const stat = statSync(p)
    if (!stat.isFile() || stat.size > 96 * 1024) throw new Error('请选择不超过 96 KiB 的代码文件')
    const bytes = readFileSync(p),
      text = bytes.toString('utf8')
    if (text.includes('\0') || !Buffer.from(text).equals(bytes)) throw new Error('请选择 UTF-8 代码文件')
    return { text, path: a.path, base }
  }
  const found = files.filter((f) => f.toLowerCase().includes(query))
  return { base, names: found.slice(0, 100), total: found.length }
}
