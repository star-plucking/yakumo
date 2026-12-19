import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { research } from '../apps/hub/src/research.ts'
import { consult } from '../apps/node/src/consult.ts'
import { store } from '../apps/hub/src/store.ts'

const root = mkdtempSync(join(tmpdir(), 'yk-research-'))
const s = store(root)
const target = { nodeId: 'dev', agent: 'codex', version: 1 }
s.run(
  'INSERT INTO devices VALUES(?,?,?,?)',
  'dev',
  'test',
  'fixture',
  JSON.stringify({ id: 'dev', enabled: true, consult: true, version: 1, runtimes: [{ kind: 'codex' }] }),
)
const service = research(
  s,
  () => async (ref, prompt, signal, web) =>
    consult(ref.agent, prompt, AbortSignal.any([signal, AbortSignal.timeout(285000)]), web),
  () => {},
)
try {
  service.action('test', {
    action: 'start',
    goal: '如何在原 Codex 会话发起只读联合评审并取回结果？区分原型已实现的能力、设想和仍待验证的能力。',
    agents: [target, target],
    publicQuery: '请只检索 OpenAI 官方 Codex 文档，Codex 如何注册和使用本地 stdio MCP 服务？',
    sources: ['apps/desktop/review.ts', 'scripts/install-review.sh'].map((path) => ({
      title: path,
      origin: path,
      text: readFileSync(path, 'utf8'),
      primary: true,
    })),
  })
  let status = ''
  while (true) {
    const [r] = service.list('test')
    if (status !== r.stage) console.log((status = r.stage))
    if (r.state !== 'running') {
      console.log(r.sources.slice(2), r.report, r.error)
      assert.equal(r.state, 'review')
      assert.ok(r.sources.length > 2)
      break
    }
    await delay(500)
  }
} finally {
  service.close()
  s.db.close()
  rmSync(root, { recursive: true, force: true })
}
