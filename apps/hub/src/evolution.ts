import { randomUUID } from 'node:crypto'
import { baseId, factory } from '../../../packages/coordination-core/runtime.ts'
import type {
  Ask,
  Experiment,
  LabView,
  ModelTarget,
  Settings,
  Sample,
  Candidate,
} from '../../../packages/protocol/coordination.ts'
import { agents } from '../../../packages/protocol/index.ts'
import type { Plan } from '../../../packages/protocol/plans.ts'
import { check, str, type Store } from './store.ts'
import { settings, bundle } from './core.ts'
import { designPrompt, evaluate } from './evaluation.ts'

type Args = Record<string, unknown>
export function target(s: Store, owner: string, value: unknown): ModelTarget {
  const ref = value as ModelTarget
  const d = s.devices(owner).find((d) => d.id === ref?.nodeId && d.enabled && !d.paused && d.consult)
  check(
    d &&
      ref.version === d.version &&
      agents.includes(ref.agent) &&
      d.runtimes.some((r) => r.kind === ref.agent && !r.blocked),
    '请选择本人可用的新版助手及模型',
    409,
  )
  return { nodeId: d.id, agent: ref.agent, version: d.version }
}
const latest = (s: Store, owner: string) =>
  s.all<Sample>('SELECT data FROM samples WHERE owner=? ORDER BY rowid DESC LIMIT 10', owner)
function save(s: Store, run: Experiment) {
  s.run(
    'INSERT INTO experiments VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
    run.owner,
    run.id,
    JSON.stringify(run),
  )
}
function queue(s: Store, owner: string, goal: string, automatic: boolean, samples: Sample[]) {
  const config = settings(s, owner)
  check(config.enabled && config.target, '自进化当前已关闭', 409)
  check(
    !s.one(
      "SELECT 1 FROM experiments WHERE owner=? AND json_extract(data,'$.state') IN ('queued','running')",
      owner,
    ),
    '已有实验正在进行',
    409,
  )
  if (automatic) {
    const start = Math.floor((Date.now() + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000
    const count = s.one(
      "SELECT count(*) AS n FROM experiments WHERE owner=? AND json_extract(data,'$.automatic')=1 AND json_extract(data,'$.started')>=?",
      owner,
      start,
    )
    if (Number(count?.n) >= config.daily) return
  }
  const run: Experiment = {
    owner,
    id: randomUUID(),
    goal,
    automatic,
    samples: samples.map((x) => x.id),
    started: Date.now(),
    parent: config.active,
    state: 'queued',
    stage: '等待设备',
    candidates: [],
  }
  save(s, run)
  return run.id
}
export function startExperiment(s: Store, owner: string, goal: unknown) {
  const config = settings(s, owner)
  return {
    id: queue(
      s,
      owner,
      str(goal, 1000),
      false,
      latest(s, owner).filter((x) => x.time >= config.since),
    ),
  }
}
export function evolutionStatus(s: Store, owner: string) {
  const config = settings(s, owner)
  return {
    enabled: config.enabled,
    active: config.active,
    runs: s
      .all<Experiment>('SELECT data FROM experiments WHERE owner=? ORDER BY rowid DESC LIMIT 5', owner)
      .map(({ goal, state, stage, started }) => ({ goal, state, stage, started })),
  }
}
export function observePlan(s: Store, p: Plan) {
  const config = settings(s, p.owner)
  if (!config.enabled || !p.started || p.started < config.since) return
  const tasks = p.steps.filter((x) => x.taskId).map((x) => s.load(x.taskId!))
  const runs = tasks.flatMap((t) => s.runs(t.id).filter((r) => !r.activity?.stop))
  const events = tasks.flatMap((t) => s.events(t.id))
  const revisions = tasks.reduce((n, t) => n + t.revision - 1, 0)
  const interventions = events.filter(
    (e) => e.actor === p.owner && ['message', 'revision', 'handoff'].includes(e.kind),
  ).length
  const issues: string[] = []
  if (revisions) issues.push('交付返工')
  if (interventions) issues.push('人工纠偏')
  if (runs.some((r) => r.stage === 'failed')) issues.push('执行失败')
  if (events.some((e) => e.kind === 'limit')) issues.push('重复唤醒')
  if (events.some((e) => e.kind === 'clarification')) issues.push('执行中遗漏目标')
  if (p.state === 'cancelled') issues.push('计划中止')
  const sample: Sample = {
    id: p.id,
    taskId: tasks[0]?.id,
    time: Date.now(),
    issues,
    history: p.history ?? [],
    interventions,
    revisions,
    calls: runs.length,
    tokens:
      runs.length && runs.every((r) => r.activity?.tokens)
        ? runs.reduce((n, r) => n + r.activity!.tokens!.total, 0)
        : undefined,
    elapsed: Date.now() - p.started,
    completed: p.state === 'done',
  }
  if (
    !s.run('INSERT OR IGNORE INTO samples VALUES(?,?,?)', p.owner, p.id, JSON.stringify(sample)).changes
  )
    return
  const recent = latest(s, p.owner).filter((x) => x.time >= config.since)
  const repeated = issues.find((k) => recent.filter((x) => x.issues.includes(k)).length >= 2)
  if (
    repeated &&
    !s.one(
      "SELECT 1 FROM experiments WHERE owner=? AND json_extract(data,'$.state') IN ('queued','running','ready')",
      p.owner,
    )
  )
    queue(s, p.owner, '改善重复出现的' + repeated, true, recent)
}

export function evolution(
  s: Store,
  ask: (owner: string) => Ask,
  online: (id: string) => boolean,
  notify: (owner: string) => void,
) {
  const active = new Map<string, AbortController>()
  let closed = false
  s.run(
    `UPDATE experiments SET data=json_set(data,'$.state','cancelled','$.stage','服务重启，已中止未完成的实验') WHERE json_extract(data,'$.state')='running'`,
  )
  function view(owner: string): LabView {
    const versions = s
      .all<Candidate>('SELECT data FROM cores WHERE owner=? ORDER BY rowid DESC', owner)
      .map((c) => ({
        id: c.id,
        parent: c.parent,
        published: c.published,
        modules: Object.keys(c.files),
      }))
    return {
      settings: settings(s, owner),
      runs: s.all<Experiment>('SELECT data FROM experiments WHERE owner=? ORDER BY rowid DESC', owner),
      samples: latest(s, owner),
      factory: baseId,
      versions: [...versions, { id: baseId, modules: Object.keys(factory) }],
    }
  }
  function configure(owner: string, config: Settings) {
    s.run('INSERT OR REPLACE INTO evolution_settings VALUES(?,?)', owner, JSON.stringify(config))
  }
  function action(owner: string, a: Args) {
    const config = settings(s, owner)
    if (a.action === 'configure') {
      check(typeof a.enabled === 'boolean', '请选择开启或关闭')
      if (!a.enabled) {
        config.enabled = false
        configure(owner, config)
        s.run(
          `UPDATE experiments SET data=json_set(data,'$.state','cancelled','$.stage','用户关闭自进化') WHERE owner=? AND json_extract(data,'$.state') IN ('running','queued')`,
          owner,
        )
        active.get(owner)?.abort()
        return
      }
      check(!active.has(owner), '请先结束当前实验', 409)
      const daily = Number(a.daily ?? 1),
        attempts = Number(a.attempts ?? 3)
      check(
        Number.isInteger(daily) &&
          daily > 0 &&
          daily <= 10 &&
          Number.isInteger(attempts) &&
          attempts > 0 &&
          attempts <= 3,
        '每日 1 至 10 轮，每轮 1 至 3 个候选',
      )
      configure(owner, {
        ...config,
        enabled: true,
        since: config.enabled ? config.since : Date.now(),
        target: target(s, owner, a.target),
        daily,
        attempts,
      })
      return
    }
    if (a.action === 'start') return startExperiment(s, owner, a.goal)
    if (a.action === 'rollback') {
      const id = str(a.id)
      bundle(s, owner, id)
      check(config.active === a.current, '当前版本已更新', 409)
      configure(owner, { ...config, active: id })
      return
    }
    const [run] = s.all<Experiment>(
      'SELECT data FROM experiments WHERE owner=? AND id=?',
      owner,
      str(a.id),
    )
    const c = run?.candidates.find((c) => c.state === 'ready')
    check(run?.state === 'ready' && c && c.id === a.candidate, '候选版本已更新', 409)
    if (a.action === 'publish') {
      check(config.enabled && run.parent === config.active, '请开启自进化并核对父版本', 409)
      c.state = run.state = 'published'
      c.published = Date.now()
      run.stage = '已发布'
      s.run('INSERT OR IGNORE INTO cores VALUES(?,?,?)', owner, c.id, JSON.stringify(c))
      configure(owner, { ...config, active: c.id })
    } else {
      check(a.action === 'reject', '未知实验操作')
      c.state = run.state = 'rejected'
      run.stage = '已拒绝'
    }
    save(s, run)
  }
  async function execute(run: Experiment, config: Settings, control: AbortController) {
    const { owner } = run,
      { signal } = control
    const stage = (name: string) => {
      signal.throwIfAborted()
      run.stage = name
      save(s, run)
      notify(owner)
    }
    const query = (prompt: string) => {
      signal.throwIfAborted()
      return ask(owner)(config.target!, prompt, signal)
    }
    try {
      run.state = 'running'
      stage('诊断协作问题')
      check(config.active === run.parent, '已切换协作版本，请按当前版本启动新实验', 409)
      const parent = bundle(s, owner, run.parent)
      const samples = run.samples.flatMap((id) =>
        s.all<Sample>('SELECT data FROM samples WHERE owner=? AND id=?', owner, id),
      )
      const failures = s
        .all<Experiment>(
          "SELECT data FROM experiments WHERE owner=? AND json_extract(data,'$.state')='failed' ORDER BY rowid DESC LIMIT 3",
          owner,
        )
        .flatMap((x) =>
          x.candidates.map((c) => c.hypothesis.slice(-200) + ' ' + c.reason?.slice(0, 240)),
        )
      for (let i = 1; i <= config.attempts; i++) {
        stage('生成第 ' + i + ' 个候选')
        const response = await query(designPrompt(parent, run.goal, samples, failures))
        signal.throwIfAborted()
        const c: Candidate = {
          parent: run.parent,
          id: '',
          created: Date.now(),
          state: 'testing',
          files: {},
          hypothesis: run.goal,
          change: '',
        }
        run.candidates.push(c)
        try {
          const payload = JSON.parse(response.text)
          c.hypothesis += '\n' + str(payload.hypothesis, 1200)
          check(
            payload.files &&
              !Array.isArray(payload.files) &&
              typeof payload.files === 'object' &&
              JSON.stringify(payload.files).length <= 64000,
            '请返回完整核心模块',
          )
          c.files = payload.files
          await evaluate(parent, c, samples, query, signal, stage)
          signal.throwIfAborted()
          c.state = run.state = 'ready'
          stage('对照通过，等待批准')
          return
        } catch (e) {
          signal.throwIfAborted()
          c.state = 'failed'
          c.reason = (e as Error).message.slice(0, 1600)
          failures.push(c.reason)
        }
      }
      run.state = 'failed'
      stage('本轮未通过')
    } catch (e) {
      if (!signal.aborted) {
        run.state = 'failed'
        stage((e as Error).message)
      }
    } finally {
      control.abort()
      active.delete(owner)
      if (!closed) kick()
    }
  }
  function kick() {
    if (closed) return
    for (const run of s.all<Experiment>(
      "SELECT data FROM experiments WHERE json_extract(data,'$.state')='queued'",
    )) {
      const config = settings(s, run.owner)
      if (!config.enabled || !config.target || active.has(run.owner) || !online(config.target.nodeId))
        continue
      const control = new AbortController()
      active.set(run.owner, control)
      void execute(run, config, control)
    }
  }
  return {
    view,
    action,
    kick,
    close() {
      closed = true
      for (const job of active.values()) job.abort()
    },
  }
}
