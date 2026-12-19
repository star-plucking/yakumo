import { randomUUID, createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, resolve, join } from 'node:path'
import { homedir } from 'node:os'
import { isUtf8 } from 'node:buffer'
import { agents, type Agent } from '../../packages/protocol/index.ts'
import { engine, baseId, digest, factory } from '../../packages/coordination-core/runtime.ts'
import { inspect } from '../node/src/workspace.ts'
import { changes, makePatch } from '../node/src/changes.ts'
import { serveMcp, type Tool } from '../node/src/mcp.ts'
import { consult } from '../node/src/consult.ts'
import { deviceApi, readConfig, type Config } from '../node/src/client.ts'
import { publishReview, queuedReview } from '../node/src/review-sync.ts'
import {
  skillReviewPrompt,
  reviewProgress,
  type ReviewTarget,
  type SkillFinding as Finding,
  type SkillUpdate,
} from '../../packages/protocol/skill-review.ts'

type Snapshot = { base: string; paths: string[]; digest: string; diff: string }
type Panel = {
  nodeId: string
  version: number
  workspaceId?: string
  project: string
  sequence: number
  stale: boolean
}

type Review = {
  id: string
  path: string
  goal: string
  criteria: string
  core: string
  roles: string[]
  agents: Agent[]
  snapshot: Snapshot
  selected?: string[]
  localOnly?: boolean
  panel?: Panel
  targets?: (ReviewTarget | null)[]
  started?: number
  attempt?: number
  pid?: number
  opinions: (Finding[] | null)[]
  exchanges?: (string | null)[][]
  errors: string[]
  report?: string
  state: 'preview' | 'running' | 'failed' | 'done'
}
type Args = Record<string, unknown>
const text = { type: 'string' }
function tool(name: string, description: string, properties: object, required = ['id']): Tool {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
  }
}
const tools = [
  tool(
    'review_preview',
    '已配对设备正式启动后自动同步至个人项目，localOnly=true 可仅保存到本机。用户请求 Yakumo 联审时先预览。path 为当前 Git 仓库根目录，默认仅已跟踪改动。paths 可显式选择变更或新文件。向用户展示范围；若有 question 先追问，补充 goal 后再预览。',
    {
      path: text,
      goal: text,
      criteria: text,
      paths: { type: 'array', items: text },
      agents: {
        type: 'array',
        items: { type: 'string', enum: agents },
        minItems: 2,
        default: ['codex', 'codex'],
        description: '至少两位，按用户指定顺序并行评审。可重复，默认两个独立 Codex 会话。',
      },
      rounds: {
        type: 'integer',
        minimum: 1,
        maximum: 6,
        default: 1,
        description: '首轮独立，后续全员交叉评审。最终复核报告不计入轮次。',
      },
      personal: { type: 'boolean' },
      localOnly: { type: 'boolean', description: '仅本机保存，不同步到配对面板。' },
      hosts: {
        type: 'array',
        items: text,
        minItems: 2,
        description:
          '仅当用户明确点名跨机时指定。顺序对应 agents，local 表示本机，其他值是本人同项目的主机名或设备 ID。',
      },
    },
    ['path', 'goal'],
  ),
  tool(
    'review_start',
    '按预览名单和轮次启动并行只读联审。随后用 review_status 等待并把报告带回原会话。',
    { id: text },
  ),
  tool(
    'review_status',
    '查进度和报告。返回 panel.url 时将链接展示给用户。wait=true 可等待最多 20 秒，进行中可继续等待。报告过期时提醒用户。',
    {
      id: text,
      wait: { type: 'boolean' },
      sync: { type: 'boolean', description: '用户要求把这条已有联审补到个人面板时传 true。' },
    },
  ),
  tool('review_retry', '只重试同一快照中尚未完成的部分。', { id: text }),
]

function capture(path: string, selected?: string[]): Snapshot {
  const info = inspect(path)
  if (!info.base || info.root !== path) throw Error('请指定 Git 仓库根目录')
  const paths = selected ?? changes(path).tracked
  if (!paths.length) throw Error('没有选中的改动。新文件请用 paths 明确指定。')
  const bytes = makePatch(path, info.base, paths)
  if (!isUtf8(bytes) || bytes.length > 96 * 1024 || bytes.includes('GIT binary patch'))
    throw Error('请选择合计不超过 96 KiB 的 UTF-8 文本差异')
  const diff = bytes.toString()
  return {
    paths,
    base: info.base,
    diff,
    digest: createHash('sha256').update(info.base).update(diff).digest('hex'),
  }
}
function positions(snapshot: Snapshot) {
  let file = -1,
    old = 0,
    next = 0,
    hunk = false
  return snapshot.diff.split('\n').map((line) => {
    if (line.startsWith('diff --git ')) {
      file++
      hunk = false
    }
    const range = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/)
    if (range) {
      old = Number(range[1])
      next = Number(range[2])
      hunk = true
      return ''
    }
    if (!hunk || ![' ', '+', '-'].includes(line[0])) return ''
    const n = line[0] === '-' ? '原 ' + old : next
    if (line[0] !== '+') old++
    if (line[0] !== '-') next++
    return snapshot.paths[file] + ':' + n
  })
}

export function localReview(root: string, dir: string, ask = consult) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = (id: string) => join(dir, id + '.json')
  const pending = new Map<string, Promise<void>>()
  const stop = new AbortController()
  const uploading = new Map<string, Promise<void>>()
  const syncErrors = new Map<string, string>()
  async function synced(id: string) {
    while (uploading.has(id)) await uploading.get(id)
  }
  function paired() {
    if (!existsSync(join(root, 'config.json'))) return
    const cfg = readConfig(root)
    if (cfg.enabled) return cfg
  }
  function panelFor(cfg: Config, path: string): Panel {
    const w = cfg.workspaces.find((w) => w.path === path)
    return {
      nodeId: cfg.id,
      version: cfg.version,
      workspaceId: w?.id,
      project: w?.project ?? basename(path),
      sequence: 0,
      stale: false,
    }
  }
  function deviceFor(r: Review) {
    const cfg = paired()
    return cfg && cfg.id === r.panel?.nodeId && cfg.version === r.panel.version ? cfg : undefined
  }
  function panelInfo(r: Review) {
    if (!r.panel) return
    const cfg = deviceFor(r)
    if (!cfg) return { state: 'disconnected' }
    const pending = existsSync(queuedReview(root, r.id, r.panel.sequence))
    return {
      project: r.panel.project,
      state: pending ? 'pending' : 'synced',
      error: pending ? syncErrors.get(r.id) : undefined,
      url: pending ? undefined : cfg.url + '/#' + r.id,
    }
  }
  function update(r: Review) {
    if (!r.panel || r.state === 'preview') return
    const cfg = deviceFor(r)
    if (!cfg) return
    r.panel.sequence++
    const { workspaceId, sequence, stale } = r.panel
    const { base, digest, paths } = r.snapshot
    // Pick public fields explicitly. Never enqueue the working path, credentials or the diff.
    const data: SkillUpdate = {
      id: r.id,
      nodeId: cfg.id,
      version: cfg.version,
      workspaceId,
      repository: basename(r.path),
      sequence,
      attempt: r.attempt!,
      started: r.started!,
      goal: r.goal,
      criteria: r.criteria,
      agents: r.agents,
      targets: r.targets,
      base,
      digest,
      paths,
      phase: r.state === 'running' ? (r.opinions.every(Boolean) ? 'cross' : 'independent') : r.state,
      opinions: r.opinions,
      exchanges: r.exchanges,
      errors: r.errors,
      report: r.report,
      stale,
    }
    syncErrors.delete(r.id)
    const work = publishReview(root, data, deviceApi(cfg)).catch((e: Error) => {
      if (uploading.get(r.id) === work) syncErrors.set(r.id, e.message)
    })
    uploading.set(r.id, work)
    void work.then(() => {
      if (uploading.get(r.id) === work) uploading.delete(r.id)
    })
  }

  function save(r: Review) {
    update(r)
    const tmp = file(r.id) + '.tmp'
    writeFileSync(tmp, JSON.stringify(r), { mode: 0o600 })
    renameSync(tmp, file(r.id))
  }
  function read(id: unknown): Review {
    if (typeof id !== 'string' || !/^[\da-f-]{36}$/.test(id) || !existsSync(file(id)))
      throw Error('找不到本机联审')
    const review: Review = JSON.parse(readFileSync(file(id), 'utf8'))
    if (review.id !== id) throw Error('本机联审编号不匹配')
    return review
  }
  async function run(r: Review) {
    const positionsByLine = positions(r.snapshot)

    r.errors = []
    r.pid = process.pid
    r.started ??= Date.now()
    r.attempt = (r.attempt ?? 0) + 1
    r.state = 'running'
    save(r)
    async function request(index: number, phase: 'independent' | 'cross') {
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(300000)])
      if (!r.targets?.[index]) {
        const step = phase === 'cross' ? r : { role: r.roles[index] }
        return ask(
          r.agents[index],
          skillReviewPrompt(r.goal, r.criteria, r.snapshot.base, r.snapshot.diff, step, index),
          signal,
        )
      }
      await synced(r.id)
      const cfg = deviceFor(r)
      if (!cfg || panelInfo(r)?.state !== 'synced')
        throw Error(syncErrors.get(r.id) ?? '无法连接联审面板，未向远端派发')
      const response = await deviceApi(cfg)('/local/skill-reviews/' + r.id + '/consult', {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          index,
          phase,
          ...reviewProgress(r),
          attempt: r.attempt,
          diff: r.snapshot.diff,
        }),
      })
      return (await response.json()) as { text: string }
    }
    for (const [row, entries] of [r.opinions, ...(r.exchanges ?? [])].entries()) {
      await Promise.all(
        r.agents.map(async (_, i) => {
          if (entries[i] !== null) return
          try {
            const result = await request(i, row === 0 ? 'independent' : 'cross')
            if (row > 0) {
              if (!result.text.trim()) throw Error('未收到交叉评审意见')
              r.exchanges![row - 1][i] = result.text
            } else {
              const items = JSON.parse(result.text)
              if (!Array.isArray(items)) throw Error('评审结果格式不正确')
              r.opinions[i] = items.map((f) => {
                const location = positionsByLine[f.line - 1]
                if (
                  !Number.isInteger(f.line) ||
                  !location ||
                  typeof f.title !== 'string' ||
                  typeof f.reason !== 'string'
                )
                  throw Error('缺少引用或差异行号越界')
                return { line: f.line, title: f.title, reason: f.reason, location }
              })
            }
          } catch (e) {
            r.errors.push(`第 ${row + 1} 轮评审 ${i + 1} · ${(e as Error).message}`)
          }
          save(r)
        }),
      )
      if (r.errors.length) break
    }
    if (!r.errors.length) {
      try {
        const response = await request(0, 'cross')
        if (!response.text.trim()) throw Error('未收到交叉复核报告')
        r.report = response.text
      } catch (e) {
        r.errors.push('交叉复核 · ' + (e as Error).message)
      }
    }
    delete r.pid
    r.state = r.errors.length ? 'failed' : 'done'
    save(r)
  }
  async function call(name: string, a: Args) {
    if (name === 'review_preview') {
      const path = resolve(String(a.path)),
        goal = String(a.goal ?? '').trim(),
        criteria = String(a.criteria ?? '')
      if (!goal) throw Error('请填写目标')
      const reviewers = (a.agents === undefined ? ['codex', 'codex'] : a.agents) as Agent[]
      if (
        !Array.isArray(reviewers) ||
        reviewers.length < 2 ||
        reviewers.some((x) => !agents.includes(x))
      )
        throw Error('请至少选择两位评审')
      const rounds = a.rounds === undefined ? 1 : a.rounds
      if (typeof rounds !== 'number' || !Number.isInteger(rounds) || rounds < 1 || rounds > 6)
        throw Error('评审轮次须为 1 到 6 的整数')
      if (
        a.paths !== undefined &&
        (!Array.isArray(a.paths) || a.paths.some((x) => typeof x !== 'string'))
      )
        throw Error('请选择变更文件')
      const selected = a.paths ? [...new Set(a.paths as string[])] : undefined
      let files = factory
      if (a.personal === true) {
        const response = await deviceApi(readConfig(root))('/local/core')
        const payload = (await response.json()) as { id: string; files: typeof factory }
        if (digest(payload.files) !== payload.id) throw Error('个人核心校验失败')
        files = payload.files
      }
      const decide = engine(files)
      const q = decide({ phase: 'clarify', goal, criteria, answers: [] }).question
      if (q) return { question: q }
      const primaryRoles = decide({ phase: 'review', goal }).roles!
      const roles = reviewers.map(
        (_, i) => primaryRoles[i] ?? '独立寻找反例，核对需求、测试覆盖与遗漏的回归路径',
      )
      const snapshot = capture(path, selected)
      const id = randomUUID(),
        core = digest(files)
      const cfg = a.localOnly === true ? undefined : paired()
      const panel = cfg ? panelFor(cfg, path) : undefined
      let targets: (ReviewTarget | null)[] | undefined
      if (a.hosts !== undefined) {
        if (!Array.isArray(a.hosts) || a.hosts.length !== reviewers.length)
          throw Error('请为每位评审指定对应主机')
        if (!cfg || !panel?.workspaceId) throw Error('跨机联审需要配对并登记该仓库')
        const response = await deviceApi(cfg)('/local/skill-reviewers', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ workspaceId: panel.workspaceId }),
          signal: AbortSignal.timeout(5000),
        })
        const choices = (await response.json()) as ReviewTarget[]
        targets = a.hosts.map((host, i) => {
          if (host === 'local' || host === cfg.id) return null
          const matches = choices.filter(
            (x) => x.agent === reviewers[i] && (x.name === host || x.nodeId === host),
          )
          if (matches.length !== 1)
            throw Error(
              '请在「我的设备」开启同项目跨机联审，按名称或设备 ID 选择唯一目标。可用主机：' +
                JSON.stringify(choices),
            )
          return matches[0]
        })
      }
      save({
        id,
        path,
        targets,
        panel,
        localOnly: a.localOnly === true,
        goal,
        criteria,
        roles,
        core,
        agents: reviewers,
        snapshot,
        selected,
        opinions: reviewers.map(() => null),
        exchanges: Array.from({ length: rounds - 1 }, () => reviewers.map(() => null)),
        errors: [],
        state: 'preview',
      })
      return {
        id,
        panel: panel ? { project: panel.project, state: 'preview', url: undefined } : undefined,
        hosts: targets?.map((t) => t?.name ?? 'local'),
        base: snapshot.base,
        digest: snapshot.digest,
        paths: snapshot.paths,
        goal,
        criteria,
        roles,
        agents: reviewers,
        rounds,
        core: core === baseId ? '出厂版' : core,
      }
    }
    let r = read(a.id)
    if (r.state === 'running' && !pending.has(r.id) && (!r.pid || !existsSync('/proc/' + r.pid))) {
      r.state = 'failed'
      r.errors.push('上次进程已退出，请重试未完成部分')
      save(r)
    }
    function stale() {
      try {
        return capture(r.path, r.selected).digest !== r.snapshot.digest
      } catch {
        return true
      }
    }
    if (name === 'review_start' || name === 'review_retry') {
      if (r.state !== (name === 'review_start' ? 'preview' : 'failed'))
        throw Error('当前状态不能启动或重复派工')
      if (stale()) throw Error('提交或改动已变化，请重新预览')
      if (name === 'review_start' && !r.localOnly && !r.panel) {
        const cfg = paired()
        if (cfg) r.panel = panelFor(cfg, r.path)
      }
      const work = run(r).finally(() => pending.delete(r.id))
      pending.set(r.id, work)
      await synced(r.id)
      return { id: r.id, state: r.state, panel: panelInfo(r) }
    }
    if (name !== 'review_status') throw Error('未知联审操作')
    if (a.wait === true && r.state === 'running' && !pending.has(r.id)) {
      // Another host owns this session. Read its shared result without starting a second run.
      for (let i = 0; i < 40 && r.state === 'running'; i++) {
        await new Promise((resolve) => setTimeout(resolve, 500))
        r = read(r.id)
      }
    }
    if (a.wait === true && pending.has(r.id)) {
      let timer: NodeJS.Timeout | undefined
      await Promise.race([
        pending.get(r.id),
        new Promise((res) => {
          timer = setTimeout(res, 20000)
        }),
      ])
      clearTimeout(timer)
      r = read(r.id)
    }
    const changed = stale()
    if (r.state !== 'preview' && r.state !== 'running') {
      if (a.sync === true && !r.panel) {
        const cfg = paired()
        if (!cfg) throw Error('请先配对 Yakumo 桌面助手')
        r.panel = panelFor(cfg, r.path)
        r.started ??= Date.now()
        r.attempt ??= 1
      }
      if (
        r.panel &&
        (r.panel.sequence === 0 ||
          changed !== r.panel.stale ||
          (a.sync === true && panelInfo(r)?.state === 'pending'))
      ) {
        r.panel.stale = changed
        save(r)
      }
      await synced(r.id)
    }
    const { round, rounds, stage, completed } = reviewProgress(r)
    return {
      id: r.id,
      panel: r.state === 'preview' ? undefined : panelInfo(r),
      base: r.snapshot.base,
      digest: r.snapshot.digest,
      state: r.state,
      stale: changed,
      round,
      rounds,
      stage,
      completed,
      agents: r.agents,
      exchanges: r.exchanges,
      errors: r.errors,
      findings: r.report ? r.opinions : undefined,
      report: r.report,
    }
  }
  return { call, close: () => stop.abort() }
}
export function reviewMcp(root: string) {
  const service = localReview(
    root,
    process.env.COLLAB_REVIEW_DIR ?? join(homedir(), '.local/state/yakumo/reviews'),
  )
  serveMcp(process.stdin, process.stdout, tools, service.call)
  process.stdin.once('end', service.close)
}
