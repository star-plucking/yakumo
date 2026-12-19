import { agents, type Device, type Task } from '../../../packages/protocol/index.ts'
import {
  reviewPhase,
  type SkillReview,
  type SkillUpdate,
  type ReviewTarget,
} from '../../../packages/protocol/skill-review.ts'
import { check, str, type Store } from './store.ts'
import { reviewFile } from './review-files.ts'

// Remote seats are deliberately limited to the same owner's ready, read-only clients for this project.
export function reviewTargets(
  s: Store,
  owner: string,
  source: Device,
  workspaceId: string,
  online: (id: string) => boolean,
): ReviewTarget[] {
  const workspace = source.workspaces.find((w) => w.id === workspaceId && !w.missing)
  check(workspace, '跨机联审需要已登记的项目', 409)
  return s
    .devices(owner)
    .filter(
      (d) =>
        d.id !== source.id &&
        d.enabled &&
        !d.paused &&
        d.remoteReview &&
        d.consult &&
        online(d.id) &&
        d.workspaces.some((w) => w.project === workspace.project && !w.missing),
    )
    .flatMap((d) =>
      d.runtimes
        .filter((r) => !r.blocked)
        .map((r) => ({ nodeId: d.id, name: d.name, agent: r.kind, version: d.version })),
    )
}
export function receiveSkillReview(s: Store, owner: string, d: Device, a: SkillUpdate) {
  check(a.nodeId === d.id && a.version === d.version && d.enabled, '设备已变更', 403)
  const id = str(a.id, 36)
  check(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id), '联审编号无效')
  const existing = s.all<Task>('SELECT data FROM tasks WHERE id=?', id)[0]
  const old = existing?.skillReview
  check(
    !existing ||
      (existing.owner === owner &&
        old?.nodeId === d.id &&
        old.version === d.version &&
        old.digest === a.digest),
    '联审不属于此设备或快照',
    409,
  )
  check(
    Number.isSafeInteger(a.sequence) &&
      a.sequence > 0 &&
      Number.isSafeInteger(a.attempt) &&
      a.attempt > 0,
    '联审进度无效',
  )
  if (old && a.sequence <= old.sequence) return { id }
  const w = d.workspaces.find((w) => w.id === a.workspaceId)
  if (a.workspaceId !== undefined && !old) check(w, '工作区不可用', 409)
  const repository = str(a.repository, 128)
  check(!/[\\/\x00-\x1f]/.test(repository) && !repository.startsWith('@team:'), '仓库名无效')
  const project = existing?.project ?? w?.project ?? repository
  check(
    Array.isArray(a.agents) && a.agents.length >= 2 && a.agents.every((k) => agents.includes(k)),
    '需要至少两位评审',
  )
  check(
    Array.isArray(a.paths) &&
      a.paths.length &&
      a.paths.every(
        (p) => typeof p === 'string' && p && !p.startsWith('/') && !p.split('/').includes('..'),
      ),
    '需要仓库相对路径',
  )
  check(/^[a-f0-9]{40,64}$/.test(a.base) && /^[a-f0-9]{64}$/.test(a.digest), '快照摘要无效')
  check(
    Array.isArray(a.opinions) && a.opinions.length === a.agents.length && Array.isArray(a.errors),
    '联审意见无效',
  )
  const opinions = a.opinions.map((items) => {
    if (items === null) return null
    check(Array.isArray(items), '联审意见无效')
    return items.map((x) => {
      check(Number.isSafeInteger(x?.line) && x.line > 0, '差异行号无效')
      return {
        line: x.line,
        location: str(x.location, 2048),
        title: str(x.title, 4096),
        reason: str(x.reason, 32000),
      }
    })
  })
  if (a.exchanges !== undefined)
    check(Array.isArray(a.exchanges) && a.exchanges.length <= 5, '交叉评审轮次无效')
  let ready = opinions.every(Boolean)
  const exchanges = a.exchanges?.map((row) => {
    check(Array.isArray(row) && row.length === a.agents.length, '交叉评审人数不符')
    check(ready || row.every((item) => item === null), '前一轮尚未收齐')
    ready = row.every(Boolean)
    return row.map((item) => (item === null ? null : str(item, 400000)))
  })
  const errors = a.errors.map((e) => str(e, 2000))
  const phase = a.phase
  check(['independent', 'cross', 'failed', 'done'].includes(phase), '无效联审阶段')
  if (phase === 'cross' || phase === 'done') check(opinions.every(Boolean), '初审意见尚未收齐')
  if (phase === 'done') check(ready && !errors.length, '交叉评审尚未完成')
  if (phase === 'failed') check(errors.length, '缺少失败记录')
  const started = a.started
  check(Number.isSafeInteger(started) && started > 0, '联审时间无效')
  const task: Task = existing ?? {
    id,
    owner,
    project,
    goal: str(a.goal),
    criteria: a.criteria ? str(a.criteria) : '',
    createdAt: started,
    state: 'working',
    revision: 1,
    seq: 0,
    members: [],
    artifacts: [],
    assignments: [],
  }
  if (a.targets !== undefined) check(Array.isArray(a.targets), '评审主机无效')
  const targets = a.targets?.map((ref, i) => {
    if (!ref) return null
    const peer = s.devices(owner).find((x) => x.id === ref.nodeId)
    check(
      peer && w && ref.agent === a.agents[i] && typeof ref.version === 'number',
      '评审主机不可用',
      403,
    )
    return { nodeId: peer.id, name: peer.name, agent: ref.agent, version: ref.version }
  })
  if (targets) check(targets.length === a.agents.length, '请为每位评审指定主机')
  const r: SkillReview = {
    nodeId: d.id,
    nodeName: d.name,
    version: d.version,
    workspaceId: a.workspaceId,
    repository,
    sequence: a.sequence,
    attempt: a.attempt,
    started,
    updated: Date.now(),
    agents: a.agents,
    targets,
    phase,
    base: a.base,
    digest: a.digest,
    paths: a.paths,
    opinions,
    exchanges,
    errors,
    stale: a.stale === true,
    report: phase === 'done' ? str(a.report, 400000) : undefined,
  }
  if (old) {
    check(
      old.attempt !== r.attempt || old.phase !== 'cross' || r.phase !== 'independent',
      '不能重放旧进度',
      409,
    )
    check(
      old.workspaceId === a.workspaceId &&
        old.base === r.base &&
        (old.exchanges?.length ?? 0) === (r.exchanges?.length ?? 0) &&
        old.repository === r.repository &&
        JSON.stringify([old.paths, old.agents, old.targets]) ===
          JSON.stringify([r.paths, r.agents, r.targets]),
      '联审输入已改变',
      409,
    )
    check(
      r.attempt >= old.attempt &&
        (old.phase !== 'done' ||
          (phase === 'done' && old.report === r.report && old.attempt === r.attempt)) &&
        (old.phase !== 'failed' || phase === 'failed' || r.attempt > old.attempt),
      '不能重放旧进度',
      409,
    )
  }
  task.skillReview = r
  task.state = phase === 'done' ? 'done' : phase === 'failed' ? 'waiting' : 'working'
  task.revision = a.attempt
  if (!old) s.event(task, 'goal', owner, task.goal)
  if (r.report && !task.artifacts.length)
    reviewFile(s, task, 'yakumo-' + id.slice(0, 8) + '.md', r.report, 'report', owner)
  const kind =
    old?.phase === 'done'
      ? 'review_stage'
      : phase === 'done'
        ? 'done'
        : phase === 'failed'
          ? 'failed'
          : 'review_stage'
  s.event(task, kind, 'system', reviewPhase(r) + (r.stale ? ' · 旧快照' : ''))
  return { id }
}
