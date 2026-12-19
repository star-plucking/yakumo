import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import { setDefaultCACertificates, getCACertificates } from 'node:tls'
import assert from 'node:assert/strict'
import { store } from '../apps/hub/src/store.ts'
import { build } from '../apps/hub/src/server.ts'
import { saveConfig, startNode } from '../apps/node/src/client.ts'
import type { Room } from '../packages/protocol/index.ts'

const root = mkdtempSync(join(tmpdir(), 'collab-supervisor-'))
const tls = join(root, 'tls')
execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
setDefaultCACertificates([...getCACertificates('default'), readFileSync(join(tls, 'cert.pem'), 'utf8')])
const db = store(root)
const password = randomUUID()
db.createUser('test', password)
const cookie = 'collab=' + db.login('test', password)
db.db.close()
let app = await build(root, tls)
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
async function waitFor(check: () => Promise<boolean>) {
  for (let n = 0; n < 900; n++) {
    if (await check()) return
    await delay(150)
  }
  throw new Error('timeout')
}
const devices: string[] = []
for (const name of ['manager', 'runner']) {
  const { code } = await api('/pairs', {})
  const auth = await api('/pair', { code, name })
  const path = join(root, name)
  mkdirSync(path)
  devices.push(path)
  saveConfig(path, {
    ...auth,
    url,
    enabled: true,
    manager: name === 'manager' ? 'dsh' : undefined,
    agents: name === 'manager' ? ['dsh'] : [],
    workspaces: [{ id: name, alias: name, project: name === 'manager' ? 'A' : 'B', path, base: '' }],
    actions:
      name === 'runner'
        ? [
            {
              workspaceId: name,
              id: 'check.demo',
              version: '1',
              program: process.execPath,
              args: ['-e', 'console.log("DEMO_OK")'],
            },
          ]
        : [],
  })
}
let nodes = devices.map((d) => startNode(d))
const online = () => waitFor(async () => nodes.every((n) => n.ready))
const id = (await api('/home')).generalId
const room = async (): Promise<Room> => api('/tasks/' + id)
async function send(text: string) {
  const { runId: run } = await api('/tasks/' + id + '/actions', {
    action: 'message',
    messageId: randomUUID(),
    revision: 1,
    text,
  })
  await waitFor(async () => {
    const r = await room()
    const j = r.runs.find((j) => j.id === run)
    if (j?.stage === 'failed') throw new Error(j.reason)
    return j?.stage === 'completed'
  })
  const r = await room()
  console.log(
    r.events.filter((e) => e.runId === run).map((e) => e.kind),
    r.memories?.length,
    'memories',
  )
  return r.events.find((e) => e.kind === 'completed' && e.runId === run)!.text
}
try {
  await online()
  const name = '青松' + randomBytes(4).toString('hex')
  console.log(
    (await send('请长期记住我的项目代号是' + name + '。调用 remember，标签为项目代号。')).slice(0, 180),
  )
  assert.ok((await room()).memories!.some((m) => m.value.includes(name)))
  await api('/tasks/' + id + '/actions', { action: 'clear_context', revision: 1 })
  await Promise.all(nodes.map((n) => n.close()))
  await app.close()
  app = await build(root, tls)
  await app.listen({ host: '127.0.0.1', port: Number(new URL(url).port) })
  nodes = devices.map((d) => startNode(d))
  await online()
  assert.equal((await api('/home')).generalId, id)
  const response = await send('请只说出我之前让你记住的项目代号。')
  console.log('restart + recall', response.includes(name))
  assert.ok(response.includes(name))
  console.log(
    (
      await send(
        '请在 B 项目立即执行已登记动作 check.demo，调用 list_actions 和 create_task，使用 agent=action。只派一次。',
      )
    ).slice(0, 240),
  )
  const [task] = (await api('/home')).tasks
  assert.equal(task?.project, 'B')
  await waitFor(async () => (await api('/tasks/' + task.id)).task.state === 'review')
  assert.ok((await room()).events.some((e) => e.link === task.id && e.text.includes('待验收')))
  const details = await api('/tasks/' + task.id)
  assert.equal(details.runs[0].exitCode, 0)
  assert.equal(details.task.artifacts[0].kind, 'report')
  console.log('manager -> model-free task -> review OK')
} finally {
  await Promise.all(nodes.map((n) => n.close()))
  await app.close()
  rmSync(root, { recursive: true })
}
