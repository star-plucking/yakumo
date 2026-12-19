import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { openSession, probe, type Kind } from './driver.ts'
import { getTask } from './mcp.ts'

const kind = process.argv[2] as Kind
const runtime = probe(kind)
console.log(runtime)
const cwd = await mkdtemp(join(tmpdir(), 'collab-smoke-'))
const marker = 'C' + randomBytes(8).toString('hex')
const taskId = randomUUID()
const events: string[][] = []
let calls = 0
const session = await openSession(
  kind,
  cwd,
  [getTask],
  async () => {
    calls++
    return { taskId }
  },
  (name, info) => events.push(info ? [name, info] : [name]),
)
console.log(session.access)
const timer = setTimeout(() => process.kill(-session.pid!, 'SIGKILL'), 150000)
try {
  const first = await session.send(
    'Remember this marker and reply only with the marker. Do not use tools. ' + marker,
  )
  assert.equal(first.trim(), marker)
  const second = await session.send(
    'What was the marker in my previous message? Reply only with the marker. Do not use tools.',
  )
  assert.equal(second.trim(), marker)
  console.log('Two turns matched')
  const tool = await session.send(
    'Call the collab MCP tool get_task exactly once. Output only the taskId returned by get_task without formatting.',
  )
  assert.ok(calls > 0, 'get_task missing')
  assert.equal(tool.trim(), taskId)
  console.log('get_task verified', calls)
} finally {
  const status = await session.close()
  clearTimeout(timer)
  await rm(cwd, { recursive: true })
  console.log('process', status)
  assert.equal(status.code, 0)
}
if (process.argv.includes('--record')) {
  await writeFile(
    'tests/fixtures/' + kind + '/events.json',
    JSON.stringify({ runtime, access: session.access, events }, null, 2) + '\n',
  )
}
