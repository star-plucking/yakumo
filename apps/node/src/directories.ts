import { randomUUID } from 'node:crypto'
import { basename, join, resolve, sep } from 'node:path'
import {
  openSync,
  readSync,
  closeSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
  renameSync,
} from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { FileEntry } from '../../../packages/protocol/index.ts'
import { fileHash } from '../../../packages/protocol/digest.ts'
import { putPath, type Api } from './transfer.ts'
import { inspect } from './workspace.ts'
import { digest } from './files.ts'

export function scopedPath(root: string, child: string) {
  if (
    child.startsWith('/') ||
    child.includes('\0') ||
    child.split('/').some((part) => ['..', '.git'].includes(part))
  )
    throw new Error('路径超出共享范围')
  const path = resolve(root, child)
  if ((path !== root && !path.startsWith(root + sep)) || realpathSync(path) !== path)
    throw new Error('路径或链接超出共享范围')
  return path
}
export function browse(root: string, child: string, query: string, start: number) {
  const path = scopedPath(root, child)
  const entries = readdirSync(path, { withFileTypes: true }).filter(
    (e) =>
      e.name !== '.git' &&
      (e.isFile() || e.isDirectory()) &&
      e.name.toLowerCase().includes(query.toLowerCase()),
  )
  entries.sort(
    (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
  )
  const files: FileEntry[] = entries.slice(start, start + 80).map((e) => {
    const stat = statSync(scopedPath(root, join(child, e.name)))
    return { name: e.name, directory: e.isDirectory(), size: stat.size, modified: stat.mtimeMs }
  })
  return { files, total: entries.length }
}
export function preview(path: string, offset: number, expected?: string) {
  const st = statSync(path)
  if (!st.isFile() || offset > st.size || offset < 0 || !Number.isSafeInteger(offset))
    throw new Error('不是文件或读取位置无效')
  const sha256 = fileHash(path)
  if (expected && expected !== sha256) throw new Error('源文件已改变，请重新打开最新版本')
  const fd = openSync(path, 'r')
  try {
    const bytes = Buffer.alloc(Math.min(32768, st.size - offset))
    const read = readSync(fd, bytes, 0, bytes.length, offset)
    const binary = bytes.includes(0)
    const text = binary
      ? ''
      : new TextDecoder().decode(bytes.subarray(0, read), { stream: offset + read < st.size })
    return {
      size: st.size,
      sha256,
      text,
      binary,
      offset,
      next: offset + (binary ? read : Math.min(read, Buffer.byteLength(text))),
    }
  } finally {
    closeSync(fd)
  }
}
export function directories(
  db: DatabaseSync,
  api: Api,
  protectedDir: string,
  busy: (path: string) => boolean,
) {
  db.exec('CREATE TABLE IF NOT EXISTS folders(id TEXT PRIMARY KEY, task TEXT, path TEXT)')
  async function share(taskId: string, folder: string) {
    const path = realpathSync(folder)
    if (
      !statSync(path).isDirectory() ||
      path === '/' ||
      path === protectedDir ||
      path.startsWith(protectedDir + '/') ||
      protectedDir.startsWith(path + '/')
    )
      throw new Error('不能共享根目录或执行端的私有数据目录')
    const id = randomUUID()
    db.prepare('INSERT INTO folders VALUES(?,?,?)').run(id, taskId, path)
    return (
      await api('/tasks/' + taskId + '/folders', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, alias: basename(path) }),
      })
    ).json()
  }
  async function execute(op: string, a: any) {
    const row = db.prepare('SELECT path FROM folders WHERE id=? AND task=?').get(a.shareId, a.taskId)
    if (!row) throw new Error('本机目录授权不存在')
    if (op === 'folder.revoke') {
      db.prepare('DELETE FROM folders WHERE id=?').run(a.shareId)
      return { ok: true }
    }
    const root = String(row.path)
    const child = String(a.path ?? '')
    if (op === 'folder.list') return browse(root, child, String(a.query ?? ''), Number(a.start ?? 0))
    const path = scopedPath(root, child)
    if (!statSync(path).isFile()) throw new Error('必须选择文件')
    if (op === 'folder.read') return preview(path, Number(a.offset ?? 0), a.sha256)
    if (!a.sha256 || fileHash(path) !== a.sha256) throw new Error('文件版本冲突，源文件未修改')
    if (op === 'folder.publish')
      return putPath(api, a.taskId, { 'x-transfer': a.key }, path, 'file', inspect(root).base, a.sha256)
    if (op === 'folder.apply') {
      if (busy(inspect(root).root)) throw new Error('工作区正在执行写任务，请结束后重试')
      const stat = statSync(path)
      const temp = path + '.collab-' + randomUUID()
      const bytes = Buffer.from(a.text, 'utf8')
      writeFileSync(temp, bytes, { mode: stat.mode, flag: 'wx' })
      renameSync(temp, path)
      return { sha256: digest(bytes) }
    }
    throw new Error('未知共享操作')
  }
  return { share, execute }
}
