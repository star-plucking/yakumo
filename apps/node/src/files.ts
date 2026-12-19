import { download, putFile, putPath } from './transfer.ts'
import { createHash } from 'node:crypto'
import { spawnSync, execFileSync } from 'node:child_process'
import {
  statSync,
  openSync,
  readSync,
  closeSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import { basename, join, resolve, sep, relative } from 'node:path'
import type { Artifact, Command, Workspace } from '../../../packages/protocol/index.ts'

export type LocalWorkspace = Workspace & { path: string }
export const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex')
export function git(dir: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}
export function repository(path: string) {
  let root = path
  while (!existsSync(join(root, '.git'))) {
    const up = resolve(root, '..')
    if (up === root) return ''
    root = up
  }
  return root
}
export function baseline(path: string) {
  if (!repository(path)) return ''
  return spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
    cwd: path,
    encoding: 'utf8',
  }).stdout.trim()
}
export function localFile(cwd: string, file: string) {
  const path = realpathSync(resolve(cwd, file))
  if (!path.startsWith(realpathSync(cwd) + sep)) throw new Error('文件不在工作区内')
  return path
}
export function applyPatch(source: string, work: string, artifact: Artifact, path: string) {
  const head = baseline(source)
  if (!artifact.base || head !== artifact.base)
    throw new Error('Git 基线冲突：需要 ' + artifact.base + '，实际 ' + (head || '无 Git 基线'))
  if (digest(readFileSync(path)) !== artifact.sha256) throw new Error('补丁摘要不匹配')
  const root = repository(source)
  git(root, 'clone', '--no-hardlinks', '--quiet', '--', root, work)
  if (baseline(work) !== artifact.base) throw new Error('克隆期间基线改变')
  git(work, 'apply', '--check', path)
  git(work, 'apply', path)
  return join(work, relative(root, source))
}
export function transfer(
  root: string,
  cmd: Pick<Command, 'taskId' | 'commandId'>,
  api: (path: string, init?: RequestInit) => Promise<Response>,
) {
  const headers = { 'x-command': cmd.commandId }
  const fetchFile = (f: Artifact) => download(api, root, cmd.taskId, headers, f)
  function publish(cwd: string, file: string, kind: string) {
    return putPath(
      api,
      cmd.taskId,
      headers,
      localFile(cwd, file),
      kind as Artifact['kind'],
      baseline(cwd),
    )
  }
  function upload(bytes: Buffer<ArrayBuffer>, name: string, kind: Artifact['kind'], base: string) {
    return putFile(
      api,
      cmd.taskId,
      headers,
      { name, kind, base, sha256: digest(bytes), size: bytes.length },
      (offset, n) => bytes.subarray(offset, offset + n),
    )
  }
  return { fetchFile, publish, upload }
}

// Only read explicit project memory files in the registered folder. Never mirror raw files to the Hub.
export function folderMemory(cwd: string) {
  return ['MEMORY.md', '.collab/MEMORY.md'].flatMap((name) => {
    const path = join(cwd, name)
    if (!existsSync(path) || realpathSync(path) !== path || !statSync(path).isFile()) return []
    const fd = openSync(path, 'r')
    try {
      const b = Buffer.alloc(8192)
      return [{ name, text: b.subarray(0, readSync(fd, b)).toString('utf8') }]
    } finally {
      closeSync(fd)
    }
  })
}
