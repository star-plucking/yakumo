import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { setDefaultCACertificates, getCACertificates } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from '../apps/hub/src/server.ts'
import { store } from '../apps/hub/src/store.ts'
import { saveConfig, startNode } from '../apps/node/src/client.ts'
import type { Room, Agent } from '../packages/protocol/index.ts'

const agent = process.argv[2] as Agent
assert.ok(['codex', 'dsh', 'antigravity'].includes(agent))
const root = mkdtempSync(join(tmpdir(), 'collab-live-'))
const tls = join(root, 'tls')
execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
setDefaultCACertificates([...getCACertificates('default'), readFileSync(join(tls, 'cert.pem'), 'utf8')])
const data = join(root, 'hub')
const s = store(data)
const password = randomUUID()
s.createUser('test', password)
const cookie = 'collab=' + s.login('test', password)
s.db.close()
const app = await build(data, tls)
const url = await app.listen({ host: '127.0.0.1', port: 0 })
async function api(path: string, body?: object) {
  const res = await fetch(url + '/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(await res.text())
  return (await res.json()) as any
}
const { code } = await api('/pairs', {})
const cfg = await api('/pair', { name: 'test', code })
const workspaces = ['A', 'B'].map((id) => {
  const path = join(root, id)
  mkdirSync(path)
  return { id, alias: id, project: id, path, base: '' }
})
saveConfig(root, { ...cfg, url, enabled: true, agents: [agent], workspaces })
const node = startNode(root)
async function waitFor(check: () => Promise<boolean>) {
  for (let n = 0; n < 900; n++) {
    if (await check()) return
    await delay(150)
  }
  throw new Error('timeout')
}
try {
  await waitFor(async () => node.ready)
  const cases = await Promise.all(
    workspaces.map(async (w) => {
      const marker = randomBytes(8).toString('hex')
      const { id } = await api('/tasks', {
        project: w.id,
        workspaceId: w.id,
        nodeId: cfg.id,
        agent,
        goal:
          '本轮只做会话测试。不使用任何工具，不读写文件，不提交验收。记住本房间的随机码，仅输出该随机码：' +
          marker,
      })
      const page = async (): Promise<Room> => await api('/tasks/' + id)
      const act = (text: string) =>
        api('/tasks/' + id + '/actions', {
          action: 'message',
          text,
          revision: 1,
          messageId: randomUUID(),
        })
      const cancel = () => api('/tasks/' + id + '/actions', { action: 'cancel', revision: 1 })
      if (agent !== 'codex') await act('不要使用工具。仅输出本房间上一轮的随机码。')
      return { marker, page, act, cancel }
    }),
  )
  await Promise.all(
    cases.map(async (c) => {
      const done = async (count: number) => {
        const r = await c.page()
        assert.equal(r.runs.find((j) => j.stage === 'failed')?.reason, undefined)
        return r.runs.filter((j) => j.stage === 'completed').length === count
      }
      if (agent === 'codex') {
        await waitFor(() => done(1))
        await c.act('不要使用工具。仅输出本房间上一轮的随机码。')
      }
      await waitFor(() => done(2))
      const r = await c.page()
      if (agent !== 'codex') assert.ok(r.events.some((e) => e.kind === 'pending'))
      const replies = r.events.filter((e) => e.kind === 'completed').map((e) => e.text.trim())
      assert.deepEqual(replies, [c.marker, c.marker])
      console.log(
        r.task.project,
        '两轮一致；独立运行',
        r.runs.map((j) => j.id),
      )
    }),
  )
  const [first, second] = cases
  await first.act('不要调用工具。请列出小于 5000 的全部素数。')
  await waitFor(async () => {
    const run = (await first.page()).runs[2]
    return run?.stage === 'accepted' || (agent !== 'codex' && run?.stage === 'received')
  })
  await first.cancel()
  await waitFor(async () => (await first.page()).task.state === 'cancelled')
  assert.equal((await first.page()).runs[2].stage, 'stopped')
  assert.equal((await second.page()).task.state, 'working')
  await second.cancel()
  await waitFor(async () => (await second.page()).task.state === 'cancelled')
  console.log('运行中取消、隔离和释放通过')
} finally {
  await node.close()
  await app.close()
  rmSync(root, { recursive: true })
}
