import {
  openSync,
  readSync,
  closeSync,
  statSync,
  mkdirSync,
  existsSync,
  appendFileSync,
  renameSync,
  unlinkSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import {
  chunkSize,
  type FileInfo,
  type Artifact,
  type Upload,
} from '../../../packages/protocol/index.ts'
import { fileHash } from '../../../packages/protocol/digest.ts'
export type Api = (path: string, init?: RequestInit) => Promise<Response>

export async function putFile(
  api: Api,
  task: string,
  headers: Record<string, string>,
  info: FileInfo,
  read: (offset: number, count: number) => Buffer<ArrayBuffer>,
) {
  const url = '/tasks/' + task + '/uploads'
  const req = async (path: string, bytes?: Buffer<ArrayBuffer>) =>
    api(url + path, {
      method: bytes ? 'PUT' : 'POST',
      headers: { ...headers, 'content-type': bytes ? 'application/octet-stream' : 'application/json' },
      body: bytes ?? JSON.stringify(info),
    })
  const start = (await (await req('')).json()) as Upload
  let { offset, artifact } = start
  while (!artifact && offset < info.size) {
    const bytes = read(offset, Math.min(info.size - offset, chunkSize))
    const next = (await (await req('/' + start.id + '?offset=' + offset, bytes)).json()) as Upload
    offset = next.offset
    artifact = next.artifact
  }
  artifact ??= (await (await req('/' + start.id + '/finish')).json()) as Artifact
  if (artifact.sha256 !== info.sha256 || artifact.size !== info.size) throw new Error('上传摘要不匹配')
  return artifact
}
export async function putPath(
  api: Api,
  task: string,
  headers: Record<string, string>,
  path: string,
  kind: Artifact['kind'],
  base: string,
  expected?: string,
) {
  const sha256 = fileHash(path)
  if (expected && sha256 !== expected) throw new Error('源文件已变化，请重新预览')
  const fd = openSync(path, 'r')
  try {
    return await putFile(
      api,
      task,
      headers,
      { sha256, kind, base, size: statSync(path).size, name: basename(path) },
      (offset, n) => {
        const buf = Buffer.alloc(n)
        if (readSync(fd, buf, 0, n, offset) !== n) throw new Error('读取时文件已变化')
        return buf
      },
    )
  } finally {
    closeSync(fd)
  }
}
const downloads = new Map<string, ReturnType<typeof saveDownload>>()
export function download(
  api: Api,
  root: string,
  task: string,
  headers: Record<string, string>,
  file: Artifact,
) {
  const key = join(root, task, file.id)
  const active = downloads.get(key)
  if (active) return active
  const result = saveDownload(api, root, task, headers, file).finally(() => downloads.delete(key))
  downloads.set(key, result)
  return result
}
async function saveDownload(
  api: Api,
  root: string,
  task: string,
  headers: Record<string, string>,
  file: Artifact,
) {
  const dir = join(root, 'inbox', task, file.id)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, basename(file.name))
  const partial = join(
    dir,
    '.download-' + file.sha256 + (file.name === '.download-' + file.sha256 ? '.part' : ''),
  )
  if (existsSync(path) && fileHash(path) === file.sha256)
    return { id: file.id, path, sha256: file.sha256 }
  let offset = existsSync(partial) ? statSync(partial).size : 0
  if (file.size === 0) appendFileSync(partial, Buffer.alloc(0), { mode: 0o600 })
  while (offset < file.size) {
    const end = Math.min(offset + chunkSize, file.size) - 1
    const r = await api('/tasks/' + task + '/files/' + file.id, {
      headers: { ...headers, range: 'bytes=' + offset + '-' + end },
    })
    if (
      r.status !== 206 ||
      r.headers.get('content-range') !== 'bytes ' + offset + '-' + end + '/' + file.size
    )
      throw new Error('下载区间不符')
    const bytes = Buffer.from(await r.arrayBuffer())
    if (bytes.length !== end - offset + 1) throw new Error('分块下载不完整')
    appendFileSync(partial, bytes, { mode: 0o600 })
    offset += bytes.length
  }
  if (fileHash(partial) !== file.sha256) {
    unlinkSync(partial)
    throw new Error('附件摘要不匹配')
  }
  renameSync(partial, path)
  return { id: file.id, path, sha256: file.sha256 }
}
