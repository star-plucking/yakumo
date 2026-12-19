import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  findings,
  type Artifact,
  type Task,
  type ReviewSource,
} from '../../../packages/protocol/index.ts'
import { check, str, hash, type Store } from './store.ts'

export function saveReviewText(s: Store, text: string) {
  const sha256 = hash(text)
  const file = join(s.root, 'files', sha256)
  if (!existsSync(file)) writeFileSync(file, text, { mode: 0o600 })
  return sha256
}
export function reviewFile(
  s: Store,
  t: Task,
  name: string,
  text: string,
  kind: Artifact['kind'],
  author: string,
  inputs: string[] = [],
) {
  const sha256 = saveReviewText(s, text)
  const item: Artifact = {
    id: randomUUID(),
    name,
    sha256,
    kind,
    size: Buffer.byteLength(text),
    runId: '',
    memberId: author,
    revision: t.revision,
    base: '',
    inputs,
  }
  t.artifacts.push(item)
  return item
}
export function readReviewFile(s: Store, file: { sha256: string }) {
  const bytes = readFileSync(join(s.root, 'files', file.sha256))
  check(hash(bytes) === file.sha256, '评审快照校验失败', 409)
  const text = bytes.toString('utf8')
  check(!text.includes('\0') && Buffer.from(text).equals(bytes), '请选择 UTF-8 文本文件')
  return text
}
export function freezeSources(s: Store, t: Task, items: unknown, source?: Task): ReviewSource[] {
  check(Array.isArray(items) && items.length, '请提供要评审的代码')
  let total = 0
  const paths = new Set<string>()
  const data = items.map((item) => {
    const path = str(item.path, 300)
    check(
      !paths.has(path) &&
        !/[\\\x00-\x1f]/.test(path) &&
        path.split('/').every((p) => p && p !== '.' && p !== '..' && p.toLowerCase() !== '.git'),
      '请使用不重复的项目相对文件名',
    )
    paths.add(path)
    let text = item.text
    if (item.artifactId) {
      const f = source?.artifacts.find((f) => f.id === item.artifactId && f.revision === source.revision)
      check(f && f.size <= 96 * 1024, '无法读取本版本的代码文件', 409)
      text = readReviewFile(s, f)
    }
    check(
      typeof text === 'string' &&
        text.trim() &&
        !text.includes('\0') &&
        Buffer.from(text).toString('utf8') === text,
      '代码须为非空 UTF-8 文本',
    )
    total += Buffer.byteLength(text)
    check(total <= 96 * 1024, '一次评审最多 96 KiB，请缩小文件范围或粘贴相关代码')
    return { path, text }
  })
  return data.map(({ path, text }) => {
    const file = reviewFile(s, t, basename(path), text, 'file', t.owner)
    return { id: file.id, path, sha256: file.sha256, lines: text.split('\n').length }
  })
}

type Edit = { file: string; line: number; before: string; after: string; issues: string[] }
export function makeReviewPatch(s: Store, t: Task, edits: Edit[]) {
  const review = t.review!
  check(Array.isArray(edits) && edits.length, '没有可生成的修复，请调整要求并重试')
  const approved = new Map(
    findings(review)
      .filter((f) => review.patch!.issues.includes(f.id))
      .map((f) => [f.id, f.file]),
  )
  const covered = new Set<string>()
  for (const edit of edits) {
    check(
      Array.isArray(edit.issues) && edit.issues.length && edit.before !== edit.after,
      '每处修改必须标明获准的问题编号并有实际变化',
    )
    for (const id of edit.issues) {
      check(approved.get(id) === edit.file, '补丁超出已批准的问题或文件范围')
      covered.add(id)
    }
  }
  check(covered.size === approved.size, '补丁没有覆盖所有选定问题')
  const modified = new Map<string, string>()
  for (const file of review.files) {
    const changes = edits.filter((e) => e.file === file.path).sort((a, b) => b.line - a.line)
    if (!changes.length) continue
    const original = readReviewFile(s, file)
    const newline = original.includes('\r\n') ? '\r\n' : '\n'
    const lines = original.split(newline)
    let upper = lines.length
    for (const e of changes) {
      check(
        Number.isSafeInteger(e.line) &&
          e.line > 0 &&
          typeof e.before === 'string' &&
          e.before.length &&
          typeof e.after === 'string' &&
          !e.after.includes('\0'),
        '补丁字段不完整',
      )
      const before = e.before.split(/\r?\n/),
        start = e.line - 1
      check(
        start + before.length <= upper && before.every((l, i) => lines[start + i] === l),
        '修改位置重叠或原文与评审快照不一致',
      )
      lines.splice(start, before.length, ...(e.after === '' ? [] : e.after.split(/\r?\n/)))
      upper = start
    }
    modified.set(file.path, lines.join(newline))
  }
  check(
    edits.every((e) => modified.has(e.file)),
    '补丁包含未评审文件',
  )
  const dir = mkdtempSync(join(tmpdir(), 'sc-review-diff-'))
  try {
    for (const [name, content] of modified) {
      for (const side of ['old', 'new']) {
        const target = join(dir, side, name)
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(
          target,
          side === 'old'
            ? readReviewFile(
                s,
                review.files.find((f) => f.path === name)!,
              )
            : content,
        )
      }
    }
    const diff = spawnSync(
      'git',
      ['diff', '--no-index', '--no-prefix', '--no-ext-diff', '--', 'old', 'new'],
      { cwd: dir, encoding: 'utf8' },
    )
    check(diff.status === 1 && diff.stdout, '没有有效的代码差异')
    for (const flags of [['--check'], []])
      execFileSync('git', ['apply', ...flags, '-'], {
        input: diff.stdout,
        cwd: join(dir, 'old'),
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    for (const [name, content] of modified)
      check(readFileSync(join(dir, 'old', name), 'utf8') === content, '补丁回放结果不匹配')
    return diff.stdout
  } finally {
    rmSync(dir, { recursive: true })
  }
}
