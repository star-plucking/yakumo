import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { setDefaultCACertificates } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from '../../apps/hub/src/server.ts'
import { store } from '../../apps/hub/src/store.ts'
import { saveConfig, startNode, type Driver } from '../../apps/node/src/client.ts'
import type { Room } from '../../packages/protocol/index.ts'

test('执行面板 · 中间步骤与最终回执、重启回看、权限隔离', { timeout: 30000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sc-activity-')),
    tls = join(dir, 'tls'),
    data = join(dir, 'hub'),
    local = join(dir, 'local')
  mkdirSync(local)
  execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
  setDefaultCACertificates([readFileSync(join(tls, 'cert.pem'), 'utf8')])
  const s = store(data)
  s.createUser('alice')
  s.createUser('bob')
  const alice = 'collab=' + s.createSession('alice', 1),
    bob = 'collab=' + s.createSession('bob', 1)
  s.db.close()
  let app = await build(data, tls)
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  async function api(path: string, body?: object, cookie = alice, status = 200) {
    const res = await app.inject({
      method: body ? 'POST' : 'GET',
      url: '/api/' + path,
      payload: body,
      headers: { cookie },
    })
    assert.equal(res.statusCode, status, path + ': ' + res.body.slice(0, 120))
    return res.json()
  }
  const pair = await api('pair', { name: 'testing', ...(await api('pairs', {})) })
  saveConfig(local, {
    ...pair,
    url,
    agents: ['codex'],
    enabled: true,
    workspaces: [{ id: 'w', path: local, project: 'sample', alias: 'test', base: '' }],
  })
  const finish = Promise.withResolvers<void>()
  const driver: Driver = async (_agent, _dir, _tools, _call, hook) => {
    const exit = Promise.withResolvers<{ code: number; signal: null }>()
    return {
      nativeId: 'test',
      pid: undefined,
      canSteer: false,
      access: { requested: 'full', verification: 'requested', source: 'test' },
      interrupt: async () => finish.resolve(),
      steer: async () => {},
      close: async () => {
        exit.resolve({ code: 0, signal: null })
        return exit.promise
      },
      exited: exit.promise,
      send: async () => {
        hook?.('turn/start')
        hook?.('activity', undefined, {
          steps: [{ id: '123456abcdef', kind: 'read', state: 'running', target: 'src/navigation.tsx' }],
        })
        await finish.promise
        hook?.('activity', undefined, {
          steps: [
            { id: '123456abcdef', kind: 'read', state: 'done' },
            {
              id: '912345abcdef',
              kind: 'command',
              state: 'done',
              target: 'git status --porcelain SECRET_VALUE',
            },
          ],
          tokens: { input: 100, output: 20, total: 120 },
        })
        return 'ok'
      },
    }
  }
  const n = startNode(local, driver)
  let closed = false
  t.after(async () => {
    finish.resolve()
    if (!closed) await n.close()
    await app.close()
    rmSync(dir, { recursive: true })
  })
  async function until(ready: () => Promise<boolean>) {
    for (let i = 0; i < 240; i++) {
      if (await ready()) return
      await delay(35)
    }
    assert.fail('未收到执行活动')
  }
  await until(async () => n.ready)
  const { id } = await api('tasks', {
    goal: 'test panel',
    nodeId: pair.id,
    workspaceId: 'w',
    agent: 'codex',
    project: 'sample',
  })
  const read = (): Promise<Room> => api('tasks/' + id)
  await until(async () => (await read()).runs[0].activity?.steps?.[0]?.state === 'running')
  const pending = await read()
  assert.equal(pending.runs[0].stage, 'accepted')
  assert.ok(pending.runs[0].activity?.startedAt)
  assert.ok(!pending.events.some((e) => e.text.includes('navigation.tsx')))
  await api('tasks/' + id, undefined, bob, 404)
  await api('devices/' + pair.id + '/quota', {}, bob, 403)
  finish.resolve()
  await until(async () => (await read()).runs[0].stage === 'completed')
  const final = await read()
  const a = final.runs[0].activity!
  assert.equal(a.tokens?.total, 120)
  assert.equal(a.steps?.length, 2)
  assert.equal(a.steps![0].state, 'done')
  assert.equal(a.steps![1].target, 'git status')
  assert.ok(a.finishedAt! >= a.startedAt!)
  assert.ok(!JSON.stringify(final).includes('SECRET_VALUE'))
  assert.deepEqual((await api('tasks/' + id + '?after=' + final.task.seq)).events, [])
  await n.close()
  closed = true
  await app.close()
  app = await build(data, tls)
  assert.deepEqual((await read()).runs[0].activity, a)
})
