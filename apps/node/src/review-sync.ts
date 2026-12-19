import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { SkillUpdate } from '../../../packages/protocol/skill-review.ts'
import type { Config } from './client.ts'
import type { Api } from './transfer.ts'

// Each revision is immutable. The MCP process and a reconnecting Node may deliver it concurrently.
const directory = (root: string) => join(root, 'review-outbox')
export const queuedReview = (root: string, id: string, sequence: number) =>
  join(directory(root), id + '.' + sequence + '.json')

export async function publishReview(root: string, update: SkillUpdate, api: Api) {
  const path = queuedReview(root, update.id, update.sequence)
  mkdirSync(directory(root), { recursive: true, mode: 0o700 })
  const body = JSON.stringify(update)
  writeFileSync(path + '.tmp', body, { mode: 0o600 })
  renameSync(path + '.tmp', path)
  return deliver(path, body, api, update.id)
}

async function deliver(path: string, body: string, api: Api, id: string) {
  const response = await api('/local/skill-reviews', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    signal: AbortSignal.timeout(4000),
  })
  const data = (await response.json()) as { id: string }
  if (data.id !== id) throw Error('中心机没有确认本次联审')
  rmSync(path, { force: true })
}

export async function resendReviews(root: string, cfg: Config, api: Api) {
  if (!existsSync(directory(root))) return
  const files = readdirSync(directory(root))
    .filter((f) => f.endsWith('.json'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  for (const file of files) {
    if (!cfg.enabled) return
    const path = join(directory(root), file)
    try {
      const body = readFileSync(path, 'utf8')
      const update = JSON.parse(body) as SkillUpdate
      if (update.nodeId !== cfg.id || update.version !== cfg.version) continue
      await deliver(path, body, api, update.id)
    } catch (error) {
      // A concurrent successful MCP upload may already have removed this revision.
      if (existsSync(path)) console.warn('联审待补传', file, (error as Error).message.slice(0, 120))
    }
  }
}
