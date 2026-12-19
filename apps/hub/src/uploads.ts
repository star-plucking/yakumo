import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  writeSync,
  statSync,
  unlinkSync,
  renameSync,
} from 'node:fs'
import { join } from 'node:path'
import { fileHash } from '../../../packages/protocol/digest.ts'
import {
  chunkSize,
  type Upload,
  type FileInfo,
  type Artifact,
  type Task,
} from '../../../packages/protocol/index.ts'
import { check, hash, str, type Store } from './store.ts'

export function uploads(s: Store, root: string) {
  mkdirSync(join(root, 'uploads'), { recursive: true, mode: 0o700 })
  s.db.exec('CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY,scope TEXT,data TEXT,artifact TEXT)')
  const part = (id: string) => join(root, 'uploads', id)
  const final = (info: FileInfo) => join(root, 'files', info.sha256)
  function state(scope: string, id: string) {
    const r = s.one('SELECT * FROM uploads WHERE id=? AND scope=?', id, scope)
    check(r, '未找到本次上传', 404)
    const info: FileInfo = JSON.parse(String(r.data))
    const artifact: Artifact | undefined = r.artifact ? JSON.parse(String(r.artifact)) : undefined
    const offset = artifact ? info.size : existsSync(part(id)) ? statSync(part(id)).size : 0
    return { id, info, offset, artifact }
  }
  function start(scope: string, body: FileInfo): Upload {
    const name = str(body.name, 200)
    check(!/[\/\\\x00-\x1f]/.test(name) && name !== '.' && name !== '..', '无效文件名')
    const { kind, size, sha256, base } = body
    check(
      ['file', 'report', 'patch'].includes(kind) &&
        Number.isSafeInteger(size) &&
        size >= 0 &&
        /^[0-9a-f]{64}$/.test(sha256) &&
        typeof base === 'string',
      '文件信息不完整',
    )
    const data = JSON.stringify({ name, kind, size, sha256, base })
    const id = hash(JSON.stringify([scope, data]))
    s.run('INSERT OR IGNORE INTO uploads(id,scope,data) VALUES(?,?,?)', id, scope, data)
    const { offset, artifact } = state(scope, id)
    return { id, offset, artifact }
  }
  function chunk(scope: string, id: string, offset: number, bytes: Buffer): Upload {
    const current = state(scope, id)
    if (current.artifact) return { id, offset: current.offset, artifact: current.artifact }
    check(offset === current.offset, '续传位置已变化，请重新查询进度', 409)
    check(
      Buffer.isBuffer(bytes) &&
        bytes.length > 0 &&
        bytes.length <= chunkSize &&
        offset + bytes.length <= current.info.size,
      '分块超出声明范围',
    )
    const fd = openSync(part(id), 'a', 0o600)
    try {
      check(writeSync(fd, bytes) === bytes.length, '分块写入不完整', 507)
    } finally {
      closeSync(fd)
    }
    return { id, offset: offset + bytes.length }
  }
  function finish(scope: string, id: string, publish: (info: FileInfo) => Artifact) {
    const { offset, info, artifact } = state(scope, id)
    if (artifact) return artifact
    const path = part(id)
    if (info.size === 0 && !existsSync(path)) closeSync(openSync(path, 'wx', 0o600))
    check(offset === info.size, '文件尚未传完', 409)
    if (fileHash(path) !== info.sha256) {
      unlinkSync(path)
      check(false, 'SHA-256 不匹配，已清除损坏的临时文件', 409)
    }
    const result = publish(info)
    if (!existsSync(final(info))) renameSync(path, final(info))
    else unlinkSync(path)
    s.run('UPDATE uploads SET artifact=? WHERE id=?', JSON.stringify(result), id)
    return result
  }
  return { start, chunk, finish }
}
export function uploadScope(t: Task, source: string) {
  check(
    !t.general && !t.skillReview && !t.review && ['working', 'waiting', 'review'].includes(t.state),
    '房间已结束或不能上传',
    409,
  )
  return JSON.stringify([t.id, t.revision, source])
}

export function range(header: string, size: number) {
  const m = /^bytes=(\d+)-(\d*)$/.exec(header)
  check(m, '无效的字节区间', 416)
  const start = Number(m[1]),
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  check(start < size && end >= start, '字节区间超出文件', 416)
  return { start, end }
}
