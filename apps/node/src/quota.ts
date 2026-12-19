import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import type { Agent } from '../../../packages/protocol/index.ts'
import type { Quota } from '../../../packages/protocol/activity.ts'
import { connect } from './rpc.ts'

type Window = { usedPercent: number; windowDurationMins?: number | null; resetsAt?: number | null }
type Group = {
  name: string
  buckets: { window: string; remaining_fraction: number; reset_time?: string }[]
}
const percent = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100

// Never forward raw quota responses, account identifiers, credit details or diagnostics.
export function codexQuota(limits: { primary: Window | null; secondary: Window | null }): Quota[] {
  return [limits.primary, limits.secondary].flatMap((w) => {
    if (!w || !percent(w.usedPercent)) return []
    return [
      {
        agent: 'codex' as const,
        minutes: w.windowDurationMins ?? undefined,
        remaining: 100 - w.usedPercent,
        resetAt: w.resetsAt ? w.resetsAt * 1000 : undefined,
      },
    ]
  })
}
export function agyQuota(groups: Group[]): Quota[] {
  const rows: Quota[] = []
  for (const group of groups) {
    const id =
      group.name === 'Gemini Models'
        ? 'gemini'
        : group.name === 'Claude and GPT models'
          ? 'other'
          : undefined
    if (!id) continue
    for (const bucket of group.buckets) {
      const minutes = bucket.window === 'weekly' ? 10080 : bucket.window === '5h' ? 300 : undefined
      const remaining = bucket.remaining_fraction * 100
      if (!minutes || typeof bucket.remaining_fraction !== 'number' || !percent(remaining)) continue
      const resetAt = bucket.reset_time ? Date.parse(bucket.reset_time) : undefined
      rows.push({
        agent: 'antigravity',
        group: id,
        minutes,
        remaining: Math.round(remaining * 100) / 100,
        resetAt: resetAt && Number.isFinite(resetAt) ? resetAt : undefined,
      })
    }
  }
  return rows
}
async function codex() {
  const rpc = connect('codex', ['app-server'], tmpdir(), () => {})
  const timer = setTimeout(() => void rpc.close(), 25000)
  try {
    await rpc.request('initialize', { clientInfo: { name: 'collab', version: '0.7.1' } })
    rpc.notify('initialized', {})
    const result = await rpc.request('account/rateLimits/read', { excludeResetCreditDetails: true })
    return codexQuota(result.rateLimits)
  } finally {
    clearTimeout(timer)
    await rpc.close()
  }
}
async function antigravity() {
  const { stdout } = await promisify(execFile)('agy', ['usage', '--json'], {
    cwd: tmpdir(),
    timeout: 30000,
  })
  const result = JSON.parse(stdout)
  return result.status === 'SUCCESS' ? agyQuota(result.command.data.groups) : []
}
export async function readQuota(agents: Agent[]): Promise<Quota[]> {
  const calls: Promise<Quota[]>[] = []
  if (agents.includes('codex')) calls.push(codex())
  if (agents.includes('antigravity')) calls.push(antigravity())
  return (await Promise.allSettled(calls)).flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
}
