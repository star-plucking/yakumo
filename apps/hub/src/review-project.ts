import { basename } from 'node:path'
import {
  findings,
  type ProjectSnapshot,
  type ReviewWindow,
  type Task,
  type Command,
} from '../../../packages/protocol/index.ts'
import { str, check, hash, strings, type Store } from './store.ts'
import { saveReviewText, reviewFile, readReviewFile } from './review-files.ts'
import type { nodeBridge } from './bridge.ts'
import { teamTargets } from './teams.ts'

type Ask = ReturnType<typeof nodeBridge>['ask']
type Args = Record<string, unknown>
function source(s: Store, owner: string, ref: Args, project: string, team?: string) {
  const d = s
    .devices(owner)
    .find((d) => d.id === ref.nodeId && d.enabled && !d.paused && d.projectReview)
  const w = d?.workspaces.find((w) => !w.missing && w.id === ref.workspaceId)
  check(d && w, '请选择自己的在线项目目录并更新助手', 403)
  if (team) check(s.inTeam(owner, team), '你不是团队成员', 403)
  check(
    team
      ? w.project.toLowerCase() === project.toLowerCase() ||
          teamTargets(s, team, () => true).some(
            (x) => x.nodeId === d.id && x.workspaceId === w.id && x.project === project && !x.blocked,
          )
      : w.project === project,
    '来源目录与评审项目不匹配',
    403,
  )
  return { nodeId: d.id, workspaceId: w.id, version: d.version, label: d.name + ' / ' + w.alias }
}

export async function projectSnapshot(s: Store, ask: Ask, owner: string, body: Args) {
  const options = body.review as Args
  if (!options?.workspace) return
  check(
    !options.files && !options.sourceTask && typeof options.workspace === 'object',
    '整项目和手动材料请选择一种',
  )
  const ref = options.workspace as Args
  const project = str(body.project, 128),
    team = body.teamId === undefined ? undefined : str(body.teamId, 64)
  const location = source(s, owner, ref, project, team)
  const { digest, bytes, skipped, base, dirty, count } = await ask(
    location.nodeId,
    'review.snapshot',
    { ...location, owner },
    90000,
  )
  check(
    /^[0-9a-f]{64}$/.test(digest) &&
      Number.isSafeInteger(count) &&
      count > 0 &&
      Number.isSafeInteger(bytes) &&
      bytes > 0,
    '项目快照无效',
  )
  check(source(s, owner, ref, project, team).version === location.version, '项目来源已变化', 409)
  return { ...location, digest, count, bytes, skipped, base, dirty } as ProjectSnapshot
}

function projectScope(s: Store, t: Task) {
  const snapshot = t.review!.project!
  const ref = source(s, t.owner, snapshot, t.project, t.teamId)
  check(ref.version === snapshot.version, '项目来源授权已变化', 403)
  return { ...ref, digest: snapshot.digest, owner: t.owner }
}
function pending(t: Task, cmd: Command) {
  const row = t.review?.pending.find((p) => p.runId === cmd.runId && !p.error)
  check(t.review?.project && cmd.review && !cmd.review.patch && row, '仅限当前项目评审', 403)
  return row
}
export async function inspectReview(
  s: Store,
  ask: Ask,
  context: () => { t: Task; cmd: Command },
  request: unknown,
) {
  const { t, cmd } = context()
  pending(t, cmd)
  const ref = projectScope(s, t)
  check(
    request && typeof request === 'object' && JSON.stringify(request).length < 32000,
    '请缩小单次查阅请求',
  )
  const result = await ask(ref.nodeId, 'review.inspect', { ...ref, request })
  const current = context()
  projectScope(s, current.t)
  const row = pending(current.t, current.cmd)
  check(Array.isArray(result.windows) && result.windows.length <= 16, '项目返回的代码段无效')
  for (const { path, start, code } of result.windows as ReviewWindow[]) {
    check(
      typeof path === 'string' &&
        path.length <= 512 &&
        path.split('/').every((v) => v && v !== '.' && v !== '..' && v.toLowerCase() !== '.git') &&
        !/[\\\x00-\x1f]/.test(path) &&
        Number.isSafeInteger(start) &&
        start > 0 &&
        typeof code === 'string' &&
        !code.includes('\0'),
      '项目返回的证据无效',
    )
    const reads = (row.reads ??= [])
    const sha256 = saveReviewText(s, code)
    if (!reads.some((r) => r.path === path && r.start === start && r.sha256 === sha256))
      reads.push({ path, start, end: start + code.split('\n').length - 1, sha256 })
  }
  if (result.windows.length) s.save(current.t)
  return result
}

// Full originals are requested only after the owner explicitly selects findings for a patch.
export async function patchOriginals(s: Store, ask: Ask, t: Task, by: string, a: Args) {
  const r = t.review!
  check(
    t.owner === by &&
      t.state === 'review' &&
      r.phase === 'report' &&
      t.revision === a.revision &&
      r.reportId === a.reportId,
    '请由发起人使用当前报告生成补丁',
    403,
  )
  const ref = projectScope(s, t)
  const approved = strings(a.issues)
  const chosen = findings(r).filter((f) => approved.includes(f.id) && !/\.(patch|diff)$/i.test(f.file))
  check(
    approved.length &&
      chosen.length === approved.length &&
      t.members.some((m) => m.id === a.memberId && !m.binding),
    '请选择有效的问题与修复成员',
  )
  const files = new Map<string, string>()
  for (const path of new Set(chosen.map((f) => f.file))) {
    const chunks: Buffer[] = []
    let offset = 0
    while (true) {
      const { size, data, sha256 } = await ask(ref.nodeId, 'review.original', {
        ...ref,
        original: { path, offset },
      })
      const chunk = Buffer.from(data, 'base64')
      check(
        size <= 8 * 1024 * 1024 && chunk.length > 0 && offset + chunk.length <= size,
        '项目文件分片无效',
      )
      chunks.push(chunk)
      offset += chunk.length
      if (offset === size) {
        const buffer = Buffer.concat(chunks)
        check(hash(buffer) === sha256, '项目原文校验失败')
        const text = buffer.toString('utf8'),
          lines = text.split(/\r?\n/)
        for (const part of r.turns.flatMap((turn) => turn.reads ?? []).filter((f) => f.path === path))
          check(
            lines.slice(part.start - 1, part.end).join('\n') === readReviewFile(s, part),
            '原文与已查阅内容不一致',
            409,
          )
        files.set(path, text)
        break
      }
    }
  }
  return (current: Task) => {
    projectScope(s, current)
    current.review!.files = [...files].map(([path, text]) => {
      const f = reviewFile(s, current, basename(path), text, 'file', t.owner)
      return { id: f.id, path, lines: text.split('\n').length, sha256: f.sha256 }
    })
  }
}
