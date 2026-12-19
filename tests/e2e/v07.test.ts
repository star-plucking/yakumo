import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { setDefaultCACertificates } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { store } from '../../apps/hub/src/store.ts'
import { build } from '../../apps/hub/src/server.ts'
import { startNode, saveConfig, type Driver } from '../../apps/node/src/client.ts'
import type { Plan } from '../../packages/protocol/plans.ts'

test('v0.7 · 用户控制、实验中止、无进化的自主计划与独立复核', { timeout: 30000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'yk-v07-')),
    tls = join(root, 'tls')
  execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
  setDefaultCACertificates([readFileSync(join(tls, 'cert.pem'), 'utf8')])
  const db = store(root)
  db.createUser('alice')
  db.createUser('bob')
  const alice = 'collab=' + db.createSession('alice', 1),
    bob = 'collab=' + db.createSession('bob', 1)
  db.db.close()
  const app = await build(root, tls)
  let node: ReturnType<typeof startNode> | undefined
  t.after(async () => {
    await node?.close()
    await app.close()
    rmSync(root, { recursive: true, force: true })
  })
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  async function api(path: string, body?: object, cookie = alice, expect = 200) {
    const res = await fetch(url + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const result = (await res.json()) as any
    assert.equal(res.status, expect, JSON.stringify(result))
    return result
  }
  const auth = await api('/pair', { name: 'local', ...(await api('/pairs', {})) })
  const dir = join(root, 'host')
  mkdirSync(dir)
  saveConfig(dir, {
    ...auth,
    url,
    enabled: true,
    agents: ['codex'],
    manager: 'codex',
    workspaces: [{ id: 'w', alias: 'demo', base: '', path: dir, project: 'demo' }],
  })
  let interrupted = 0,
    experiments = 0,
    verified = 0
  const calls: string[] = []
  const driver: Driver = async (kind, cwd, tools, call, hook, resume, state, review) => {
    const result = { code: 0, signal: null }
    const wait = Promise.withResolvers<string>()
    return {
      nativeId: randomUUID(),
      access: { requested: 'full', verification: 'limited', source: 'fixture' },
      pid: undefined,
      canSteer: false,
      close: async () => result,
      exited: Promise.resolve(result),
      interrupt: async () => {
        interrupted++
        wait.resolve('stopped')
      },
      steer: async () => {},
      send: async (prompt) => {
        if (review) {
          assert.equal(tools.length, 0)
          assert.notEqual(cwd, dir)
          if (prompt.startsWith('你是独立复核员')) {
            verified++
            return JSON.stringify({ status: verified === 1 ? 'return' : 'pass', reason: '核验范围' })
          }
          experiments++
          return wait.promise
        }
        calls.push(prompt)
        await call('submit_for_acceptance', { summary: '可独立复核的结论', artifacts: [] })
        return 'done'
      },
    }
  }
  node = startNode(dir, driver)
  async function until(fn: () => boolean | Promise<boolean>) {
    for (let i = 0; i < 200; i++) {
      if (await fn()) return
      await delay(35)
    }
    assert.fail('等待运行结束超时')
  }
  await until(() => node!.ready)
  const target = { nodeId: auth.id, version: auth.version, agent: 'codex' }
  const config = { action: 'configure', target, enabled: true }
  const lab = () => api('/evolution')
  assert.equal((await lab()).settings.enabled, false)
  await api('/evolution', config, bob, 409)
  await api('/evolution', config)
  await api('/evolution', { action: 'start', goal: '减少重复分工' })
  await until(() => experiments === 1)
  await api('/evolution', { action: 'configure', enabled: false })
  await until(() => interrupted === 1)
  assert.equal((await lab()).runs[0].state, 'cancelled')
  assert.deepEqual((await api('/evolution', undefined, bob)).runs, [])
  const step = {
    ...target,
    workspaceId: 'w',
    kind: 'task',
    goal: '调查资料',
    criteria: '列出核验范围',
    dependsOn: [],
  }
  const { id } = await api('/plans', {
    action: 'create',
    draftId: randomUUID(),
    project: 'demo',
    goal: '撰写报告',
    steps: [step, { ...step, goal: '最终交付', dependsOn: [1] }],
  })
  const plan = async (): Promise<Plan> => (await api('/plans'))[0]
  await api('/plans', { action: 'approve', id, version: 1, autonomous: true, budget: 1 })
  await until(async () => (await plan()).steps[1].state === 'review')
  const p = await plan()
  assert.equal(p.steps[0].autoAccepted, true)
  assert.equal(p.steps[0].taskRevision, 2)
  assert.equal(p.steps[0].reworks, 1)
  assert.equal(calls.length, 3)
  assert.match(calls[2], /可独立复核的结论/)
  assert.equal(verified, 2)
  assert.equal(experiments, 1)
  await api('/tasks/' + p.steps[1].taskId + '/actions', { revision: 1, action: 'accept', artifacts: [] })
  assert.equal((await plan()).state, 'done')
  assert.deepEqual((await lab()).samples, [])
})
