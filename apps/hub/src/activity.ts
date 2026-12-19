import type { Command, Run, Receipt } from '../../../packages/protocol/index.ts'
import {
  safeFile,
  toolName,
  commandName,
  addUsage,
  type RunActivity,
} from '../../../packages/protocol/activity.ts'

export function startActivity(cmd: Command): RunActivity {
  return { queuedAt: Date.now(), stop: cmd.type === 'run.stop' || undefined, round: cmd.review?.round }
}

const count = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 1e12
export function recordActivity(job: Run, r: Receipt) {
  const now = Date.now()
  const a = job.activity
  if (!a) return
  if (r.stage === 'accepted') a.startedAt ??= now
  if (r.stage && ['completed', 'stopped', 'failed', 'unknown'].includes(r.stage)) a.finishedAt = now
  const frame = r.activity
  if (!frame) return
  const { tokens, context, steps } = frame
  if (tokens && count(tokens.input) && count(tokens.output) && count(tokens.total))
    a.tokens = addUsage(a.tokens, tokens)
  if (context && count(context.used) && count(context.size) && context.size > 0)
    a.context = { used: context.used, size: context.size }
  if (!Array.isArray(steps)) return
  const items = (a.steps ??= [])
  for (const step of steps.slice(0, 80)) {
    if (
      !step ||
      typeof step.id !== 'string' ||
      !/^[0-9a-f]{12}$/.test(step.id) ||
      !['read', 'write', 'search', 'command', 'tool', 'attach', 'snapshot', 'patch'].includes(
        step.kind,
      ) ||
      !['running', 'done', 'failed'].includes(step.state)
    )
      continue
    const previous = items.find((x) => x.id === step.id)
    if (previous) {
      previous.state = step.state
      continue
    }
    const target =
      step.kind === 'command'
        ? commandName(step.target)
        : step.kind === 'tool'
          ? toolName(step.target)
          : safeFile(step.target)
    if (items.length === 80) {
      items.shift()
      a.omitted = (a.omitted ?? 0) + 1
    }
    items.push({ id: step.id, kind: step.kind, target, state: step.state, at: now })
  }
}
