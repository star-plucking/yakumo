import { execFileSync } from 'node:child_process'
import { isUtf8 } from 'node:buffer'
import { join, resolve, sep } from 'node:path'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import type { ReviewWindow } from '../../../packages/protocol/index.ts'
import { baseline, digest, repository, type LocalWorkspace } from './files.ts'

type Entry = { path: string; sha256: string; lines: number; bytes: number }
type Manifest = { workspaceId: string; entries: Entry[] }
type Request = {
  list?: string
  offset?: number
  search?: string[]
  scope?: string
  files?: { path: string; start?: number; count?: number }[]
}
const ignored =
  /^(?:\.git|\.svn|\.hg|\.data|\.tools|\.ssh|\.aws|\.gnupg|\.venv|\.cache|\.next|\.gradle|__pycache__|node_modules|dist|build|coverage|cmake-build-.*)$/i
const privateName =
  /^(?:\.env(?:\..*)?|\.netrc|\.?npmrc|\.pypirc|\.git-credentials|id_(?:rsa|ecdsa|ed25519).*|(?:service[-_]?account|credentials?|secrets?)(?:\..*)?|.*\.(?:key|pem|p12|pfx|jks|keystore))$/i
const vendor = /^(?:third[_-]?party|vendor|external|drivers|middlewares|deps|libs?)\//i
const maxFile = 8 * 1024 * 1024

function plainFiles(dir: string, prefix = ''): string[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((f) => {
    const path = prefix + f.name
    if (!f.isDirectory()) return [path]
    if (
      f.name === 'target' ||
      ignored.test(f.name) ||
      privateName.test(f.name) ||
      existsSync(join(dir, path, '.git'))
    )
      return []
    return plainFiles(dir, path + '/')
  })
}
function put(root: string, data: Buffer) {
  const sha = digest(data)
  if (!existsSync(join(root, sha))) writeFileSync(join(root, sha), data, { mode: 0o600 })
  return sha
}
function get(root: string, sha: string) {
  if (!/^[0-9a-f]{64}$/.test(sha)) throw Error('评审快照编号无效')
  const bytes = readFileSync(join(root, sha))
  if (digest(bytes) !== sha) throw Error('项目快照校验失败')
  return bytes
}
export function freezeProject(root: string, workspace: LocalWorkspace) {
  const dir = workspace.path,
    dest = join(root, 'review-snapshots')
  if (realpathSync(dir) !== dir) throw Error('登记目录已改变')
  const git = (...args: string[]) =>
    execFileSync('git', ['--no-optional-locks', ...args], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
  const repo = repository(dir)
  const base = baseline(dir)
  const names = repo
    ? git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.')
        .split('\0')
        .filter(Boolean)
    : plainFiles(dir)
  const entries: Entry[] = []
  let bytes = 0,
    skipped = 0
  mkdirSync(dest, { recursive: true, mode: 0o700 })
  for (const path of [...new Set(names)].sort()) {
    const file = resolve(dir, path)
    skipped++
    if (
      !file.startsWith(dir + sep) ||
      file.startsWith(resolve(root) + sep) ||
      path.length > 512 ||
      /[\\\x00-\x1f]/.test(path) ||
      path
        .split('/')
        .some(
          (p) =>
            !p || p === '.' || p === '..' || p === 'target' || ignored.test(p) || privateName.test(p),
        )
    )
      continue
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || !stat.size || stat.size > maxFile || realpathSync(file) !== file) continue
    const data = readFileSync(file)
    if (data.includes(0) || !isUtf8(data)) continue
    const text = data.toString('utf8')
    if (!text.trim() || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) continue
    entries.push({ path, sha256: put(dest, data), lines: text.split('\n').length, bytes: data.length })
    bytes += data.length
    skipped--
  }
  if (!entries.length) throw Error('项目中没有可评审的 UTF-8 文本')
  const id = put(dest, Buffer.from(JSON.stringify({ workspaceId: workspace.id, entries })))
  return {
    digest: id,
    count: entries.length,
    bytes,
    skipped,
    base,
    dirty: !!repo && !!git('status', '--porcelain', '--untracked-files=normal', '--', '.'),
  }
}

export function inspectProject(
  root: string,
  workspaceId: string,
  id: string,
  request: Request,
  original?: { path: string; offset: number },
) {
  const dest = join(root, 'review-snapshots')
  const snapshot: Manifest = JSON.parse(get(dest, id).toString('utf8'))
  if (snapshot.workspaceId !== workspaceId) throw Error('项目快照与工作区不符')
  const entries = snapshot.entries
  if (original) {
    const match = entries.find((f) => f.path === original.path)
    if (
      !match ||
      !Number.isSafeInteger(original.offset) ||
      original.offset < 0 ||
      original.offset >= match.bytes
    )
      throw Error('无效的快照文件或偏移')
    const bytes = get(dest, match.sha256)
    return {
      sha256: match.sha256,
      size: match.bytes,
      data: bytes.subarray(original.offset, original.offset + 384 * 1024).toString('base64'),
    }
  }
  const windows: ReviewWindow[] = [],
    messages: string[] = []
  const read = (f: Entry) => get(dest, f.sha256).toString('utf8').split(/\r?\n/)
  // The complete index stays on the source host. Pages include vendor sources as well.
  const catalog = entries.sort((a, b) => Number(vendor.test(a.path)) - Number(vendor.test(b.path)))
  const offset = Number.isSafeInteger(request.offset) && request.offset! > 0 ? request.offset! : 0
  let index
  if (typeof request.list === 'string') {
    const selected = catalog.filter((e) => e.path.toLowerCase().includes(request.list!.toLowerCase()))
    const modules = new Map<string, number>()
    for (const f of selected) {
      const folder = f.path.includes('/') ? f.path.split('/')[0] : './'
      modules.set(folder, (modules.get(folder) ?? 0) + 1)
    }
    const paths: string[] = []
    let budget = 20000
    for (const f of selected.slice(offset)) {
      const p = f.path + ' (' + f.lines + ')'
      budget -= Buffer.byteLength(p) + 3
      if (budget < 0 || paths.length >= 420) break
      paths.push(p)
    }
    index = {
      total: selected.length,
      modules: [...modules].slice(0, 90),
      paths,
      next: offset + paths.length < selected.length ? offset + paths.length : undefined,
    }
  }
  const matches: { term: string; path: string; line: number; text: string }[] = []
  const words = Array.isArray(request.search)
    ? [
        ...new Set(request.search.filter((q) => typeof q === 'string' && q.trim() && q.length <= 120)),
      ].slice(0, 10)
    : []
  if (words.length) {
    const terms = words.map((w) => w.toLowerCase())
    const seen = words.map(() => 0)
    const perTerm = Math.min(24, Math.floor(60 / words.length))
    const scope = typeof request.scope === 'string' ? request.scope.toLowerCase() : ''
    for (const file of catalog) {
      if (seen.every((n) => n >= offset + perTerm)) break
      if (!file.path.toLowerCase().includes(scope)) continue
      const lines = read(file)
      for (let i = 0; i < lines.length; i++) {
        const source = lines[i].toLowerCase()
        for (const [k, term] of words.entries()) {
          if (seen[k] >= offset + perTerm || !source.includes(terms[k])) continue
          if (seen[k]++ >= offset)
            matches.push({ term, path: file.path, line: i + 1, text: lines[i].trim().slice(0, 180) })
        }
      }
    }
  }
  let budget = 56 * 1024
  const requested =
    request.list === '' &&
    !request.offset &&
    !request.search?.length &&
    entries.length <= 16 &&
    entries.reduce((sum, f) => sum + f.bytes, 0) < 48000 &&
    entries.every((f) => f.lines <= 500)
      ? entries.map((f) => ({ path: f.path, start: 1, count: f.lines }))
      : Array.isArray(request.files)
        ? request.files
        : []
  for (const item of requested.slice(0, 16)) {
    const file = entries.find((f) => f.path === item?.path)
    const start = item?.start ?? 1
    if (!file || !Number.isInteger(start) || start < 1 || start > file.lines) {
      messages.push('未找到文件或行号 ' + String(item?.path).slice(0, 512))
      continue
    }
    const count = Number.isInteger(item.count) && item.count! > 0 ? Math.min(item.count!, 500) : 160
    const lines = read(file)
    const slice: string[] = []
    for (const l of lines.slice(start - 1, start - 1 + count)) {
      const size = Buffer.byteLength(l) + 1
      if (size > budget) break
      budget -= size
      slice.push(l)
    }
    if (slice.length) windows.push({ path: file.path, start, code: slice.join('\n') })
    if (slice.length < Math.min(count, file.lines - start + 1))
      messages.push('请另取 ' + file.path + ' 第 ' + (start + slice.length) + ' 行起的内容')
  }
  return { index, matches, windows, messages }
}
