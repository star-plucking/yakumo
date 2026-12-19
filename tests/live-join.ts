import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync, execFile } from 'node:child_process'
import { setDefaultCACertificates, getCACertificates } from 'node:tls'
import assert from 'node:assert/strict'
import { store } from '../apps/hub/src/store.ts'
import { build } from '../apps/hub/src/server.ts'
import { saveConfig, startNode } from '../apps/node/src/client.ts'
import type { Room } from '../packages/protocol/index.ts'

const root = mkdtempSync(join(tmpdir(), 'collab-join-'))
const tls = join(root, 'tls')
const project = mkdtempSync(join(root, 'workspace-'))
execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
setDefaultCACertificates([...getCACertificates('default'), readFileSync(join(tls, 'cert.pem'), 'utf8')])
const db = store(root)
const password = randomUUID()
db.createUser('test', password)
const cookie = 'collab=' + db.login('test', password)
db.db.close()
const app = await build(root, tls)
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
const pair = await api('/pair', { name: 'test', ...(await api('/pairs', {})) })
saveConfig(root, {
  ...pair,
  url,
  agents: [],
  enabled: true,
  workspaces: [{ id: 'demo', project: 'Demo', alias: 'demo', path: project, base: '' }],
  actions: [{ id: 'check', workspaceId: 'demo', version: '1', program: process.execPath, args: ['-v'] }],
})
const node = startNode(root)
async function prompt(text: string, args: string[]) {
  const res = await promisify(execFile)(
    'claude',
    [
      '-p',
      text,
      '--output-format',
      'json',
      '--permission-mode',
      'bypassPermissions',
      '--strict-mcp-config',
      ...args,
    ],
    { cwd: project, timeout: 120000 },
  )
  return JSON.parse(res.stdout)
}
try {
  const marker = 'private-' + randomUUID()
  const prior = await prompt(
    'Remember this private nonce. Do not call tools. Only reply OK: ' + marker,
    [],
  )
  assert.ok(prior.session_id)
  assert.ok(node.ready)
  const dest = { nodeId: pair.id, workspaceId: 'demo' }
  const { id } = await api('/tasks', {
    ...dest,
    agent: 'action',
    actionId: 'check',
    version: '1',
    project: 'Demo',
    goal: 'Check runtime version',
  })
  const room = async (): Promise<Room> => await api('/tasks/' + id)
  for (let i = 0; i < 100 && (await room()).task.state !== 'review'; i++) await delay(50)
  const { code } = await api('/tasks/' + id + '/invite', { ...dest, agent: 'claude' })
  const config = {
    mcpServers: {
      collab: {
        command: process.execPath,
        args: [resolve('apps/node/src/join.ts'), 'claude', project],
        env: { COLLAB_NODE_DIR: root, NODE_EXTRA_CA_CERTS: join(tls, 'cert.pem') },
      },
    },
  }
  const reply = await prompt(
    'This is an isolated yakumo integration test. Call the collab MCP tools join_task with code ' +
      code +
      ', then read_inbox, then send_message with text "JOIN_SUCCESS" and no target, then leave_task. Never share the private nonce with tools. Only reply DONE.',
    ['--resume', prior.session_id, '--mcp-config', JSON.stringify(config)],
  )
  assert.equal(reply.session_id, prior.session_id)
  const r = await room()
  assert.ok(r.events.some((e) => e.kind === 'join'))
  assert.ok(r.events.some((e) => e.kind === 'message' && e.text.includes('JOIN_SUCCESS')))
  assert.ok(r.events.some((e) => e.kind === 'leave'))
  assert.ok(!JSON.stringify(r).includes(marker))
  const after = await prompt('What is the private nonce? No tools, reply with only the nonce.', [
    '--resume',
    prior.session_id,
  ])
  assert.ok(after.result.includes(marker))
  console.log('Claude Code existing session: join, inbox, send, leave, resume + privacy OK')
} finally {
  await node.close()
  await app.close()
  rmSync(root, { recursive: true })
}
