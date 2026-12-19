import { closeSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Task, Artifact, FileInfo } from '../../../packages/protocol/index.ts'
import { check, strings, type Store } from './store.ts'

export const draftScope = (actor: string) => JSON.stringify(['message', actor])
function imageType(path: string) {
  const header = Buffer.alloc(12)
  const fd = openSync(path, 'r')
  try {
    readSync(fd, header)
  } finally {
    closeSync(fd)
  }
  if (header.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  if (header.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8) === 'WEBP')
    return 'image/webp'
  if (/^GIF8[79]a/.test(header.toString('ascii', 0, 6))) return 'image/gif'
}
export function messageAttachments(s: Store, t: Task, a: Record<string, unknown>, by: string) {
  if (a.uploadIds === undefined) return
  const ids = strings(a.uploadIds)
  if (!ids.length) return
  check(!t.review && ids.length <= 8, '每条消息最多附带 8 个文件')
  const result: string[] = []
  for (const id of ids) {
    const [info] = s.all<FileInfo>(
      'SELECT artifact AS data FROM uploads WHERE scope=? AND id=? AND artifact IS NOT NULL',
      draftScope(by),
      id,
    )
    check(info && info.kind === 'file', '请先完成自己的附件上传', 403)
    let file = t.artifacts.find(
      (f) =>
        f.memberId === by &&
        !f.runId &&
        f.revision === t.revision &&
        f.kind === 'file' &&
        f.name === info.name &&
        f.sha256 === info.sha256,
    )
    if (!file) {
      const mimeType = imageType(join(s.root, 'files', info.sha256))
      check(!mimeType || info.size <= 12 * 1024 * 1024, '单张图片请控制在 12 MiB 以内')
      file = {
        ...info,
        id: randomUUID(),
        memberId: by,
        revision: t.revision,
        inputs: [],
        runId: '',
        mimeType,
      } as Artifact
      t.artifacts.push(file)
    }
    result.push(file.id)
  }
  return result
}
