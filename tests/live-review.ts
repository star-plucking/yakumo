import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { localReview } from '../apps/desktop/review.ts'
const dir = mkdtempSync(join(tmpdir(), 'yk-live-review-'))
const git = (...args: string[]) => execFileSync('git', args, { cwd: dir })
const file = join(dir, 'quantity.js')
const service = localReview(dir, join(dir, 'reviews'))
try {
  git('init', '-q')
  writeFileSync(file, 'export function positive(n) { return n > 0 }\n')
  git('add', 'quantity.js')
  git('-c', 'user.name=local', '-c', 'user.email=local@example.org', 'commit', '-qm', 'base')
  writeFileSync(file, 'export function positive(n) { return n >= 0 }\n')
  const { id } = await service.call('review_preview', {
    path: dir,
    goal: '正数检查必须拒绝零，请检查该变更',
  })
  await service.call('review_start', { id })
  let result
  do {
    result = await service.call('review_status', { id, wait: true })
  } while (result.state === 'running')
  console.log(result)
  assert.equal(result.state, 'done')
  assert.equal(result.completed, 2)
  assert.match(result.report!, /0|零/)
} finally {
  service.close()
  rmSync(dir, { recursive: true, force: true })
}
