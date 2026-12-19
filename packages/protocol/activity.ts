import type { RoomEvent, Run } from './index.ts'
export type Operation =
  'read' | 'write' | 'search' | 'command' | 'tool' | 'attach' | 'snapshot' | 'patch'
export type Progress = {
  id: string
  kind: Operation
  target?: string
  state: 'running' | 'done' | 'failed'
}
export type TokenUsage = { input: number; output: number; total: number }
export type ActivityFrame = {
  steps?: Progress[]
  tokens?: TokenUsage
  context?: { used: number; size: number }
}
export type RunActivity = {
  queuedAt: number
  startedAt?: number
  finishedAt?: number
  stop?: boolean
  round?: number
  steps?: (Progress & { at: number })[]
  omitted?: number
  tokens?: TokenUsage
  context?: ActivityFrame['context']
}

// Pre-0.5 runs have no activity field. Use their original queue and receipt times only.
export function activityHistory(runs: Run[], events: RoomEvent[]) {
  if (runs.every((r) => r.activity)) return runs
  const history = new Map<string, RunActivity>()
  for (const event of events) {
    if (!event.runId) continue
    if (event.kind === 'queued') {
      history.set(event.runId, { queuedAt: event.time, stop: event.text === '等待设备确认停止' })
      continue
    }
    const record = history.get(event.runId)
    if (!record) continue
    if (event.kind === 'accepted') record.startedAt ??= event.time
    if (['completed', 'stopped', 'failed', 'unknown'].includes(event.kind))
      record.finishedAt = event.time
  }
  return runs.map((r) => (r.activity ? r : { ...r, activity: history.get(r.id) }))
}

export function safeFile(path: unknown) {
  if (
    typeof path !== 'string' ||
    !path ||
    path.length > 120 ||
    !/^[\p{L}\p{N}_ -][\p{L}\p{N}_ ./()-]*$/u.test(path)
  )
    return
  if (
    path
      .split('/')
      .some(
        (s) =>
          !s ||
          s.startsWith('.') ||
          /(secret|password|passwd|credential|private|api[-_]?key|token|id_rsa|id_ed25519|\.key$|\.pem$|\.p12$|\.pfx$|\.env$|[a-zA-Z0-9_-]{32})/i.test(
            s,
          ),
      )
  )
    return
  return path
}

// Command arguments, tool input, output and unrelated file paths never go to the activity feed.
const commands = new Set(
  (
    'git npm pnpm yarn bun node python python3 cargo go rustc make ninja cmake ctest tsc ' +
    'deno docker pytest rg grep ls cat sed find pwd wc head tail bash sh zsh uv pip pip3 ' +
    'g++ gcc clang java javac'
  ).split(' '),
)
const verbs = new Set(
  (
    'status log diff add commit show branch checkout fetch pull push switch merge rebase ' +
    'clone worktree rev-parse ls-files test install build run lint typecheck check exec dev ' +
    'start fmt clean version'
  ).split(' '),
)
export function commandName(command: unknown) {
  if (typeof command !== 'string') return
  const clean = command.trim().replace(/^(?:\/(?:usr\/)?bin\/)?(?:bash|sh|zsh)\s+-l?c\s+['"]?/, '')
  const [bin, verb] = clean.split(/[\s;&|'"<>]/, 2)
  const name = bin.split('/').at(-1)!
  if (!commands.has(name)) return
  return verbs.has(verb) ? name + ' ' + verb : name
}

const tools = new Set(
  (
    'get_task get_context list_members read_inbox send_message read_project_memory ' +
    'save_project_memory list_files read_file publish_file fetch_file publish_shared ' +
    'propose_patch list_agents delegate submit_result submit_for_acceptance fork_codex ' +
    'ask_user evolution_status start_evolution propose_plan list_plans get_overview recall remember forget inspect_task follow_task create_task ' +
    'start_discussion list_actions run_action'
  ).split(' '),
)
export function toolName(name: unknown) {
  if (typeof name !== 'string') return
  const short = name.replace(/^mcp__collab__/, '')
  if (tools.has(short)) return short
}

export function addUsage(previous: TokenUsage | undefined, delta: TokenUsage): TokenUsage {
  return {
    input: (previous?.input ?? 0) + delta.input,
    output: (previous?.output ?? 0) + delta.output,
    total: (previous?.total ?? 0) + delta.total,
  }
}
export type Quota = {
  agent: 'codex' | 'antigravity'
  group?: 'gemini' | 'other'
  minutes?: number
  remaining: number
  resetAt?: number
}
