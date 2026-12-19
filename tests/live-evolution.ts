// Two generations in a temporary test account. The approval here is a simulated user action.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { consult } from '../apps/node/src/consult.ts'
import { factory, baseId } from '../packages/coordination-core/runtime.ts'
import { store } from '../apps/hub/src/store.ts'
import { evolution, observePlan } from '../apps/hub/src/evolution.ts'
import { core } from '../apps/hub/src/core.ts'
import type { Snapshot } from '../packages/coordination-core/types.ts'
const owner = 'fixture'
const root = mkdtempSync(join(tmpdir(), 'yk-live-evolution-'))
const s = store(root)
const target = { nodeId: 'dev', agent: 'codex', version: 1 }
s.run(
  'INSERT INTO devices VALUES(?,?,?,?)',
  'dev',
  owner,
  'fixture',
  JSON.stringify({ id: 'dev', enabled: true, consult: true, version: 1, runtimes: [{ kind: 'codex' }] }),
)
const lab = evolution(
  s,
  () => async (ref, prompt, signal) =>
    consult(ref.agent, prompt, AbortSignal.any([signal, AbortSignal.timeout(290000)])),
  () => true,
  () => {},
)
const history: Snapshot[] = [
  {
    phase: 'plan',
    steps: [
      { goal: '补充操作记录', kind: 'task', state: 'pending', dependsOn: [] },
      { goal: '核实公告版本', kind: 'task', state: 'pending', dependsOn: [] },
      { goal: '复核证据', kind: 'task', state: 'pending', dependsOn: [2] },
    ],
  },
]
try {
  const action = (a: Record<string, unknown>) => s.transaction(() => lab.action(owner, a))
  action({ action: 'configure', enabled: true, target, attempts: 1 })
  observePlan(s, {
    owner,
    id: 'sample',
    goal: '验证交接',
    project: 'demo',
    steps: [],
    history,
    version: 1,
    state: 'done',
    started: Date.now(),
    updated: Date.now(),
  })
  const trials = []
  for (const goal of [
    '调研报告经常沿用过时的二手资料。请优先使用最新的一手来源，仅改来源排序，保持其它行为。',
    '多个步骤同时就绪时优先派出后续依赖链更长的任务，减少关键路径等待。只改 plan 算法。',
  ]) {
    const old = lab.view(owner).settings.active
    action({ action: 'start', goal })
    lab.kick()
    let stage = ''
    for (;;) {
      const run = lab.view(owner).runs[0]
      if (stage !== run.stage) console.log((stage = run.stage))
      if (run.state !== 'running') {
        const c = run.candidates.at(-1)!
        assert.equal(run.state, 'ready', c?.reason ?? stage)
        assert.equal(c.parent, old)
        assert.equal(c.replay, history.length)
        assert.equal(lab.view(owner).settings.active, old)
        action({ action: 'publish', id: run.id, candidate: c.id })
        assert.equal(lab.view(owner).settings.active, c.id)
        const { change, ...snapshot } = c
        trials.push(snapshot)
        break
      }
      await delay(500)
    }
  }
  const current = lab.view(owner).settings.active
  assert.deepEqual(core(s, owner, current)(history[0]).order, [1, 0])
  action({ action: 'configure', enabled: false })
  assert.equal(lab.view(owner).settings.active, current)
  action({ action: 'rollback', id: baseId, current })
  assert.equal(lab.view(owner).settings.active, baseId)
  console.log(JSON.stringify({ baseline: factory, trials }))
} finally {
  lab.close()
  s.db.close()
  rmSync(root, { recursive: true, force: true })
}
