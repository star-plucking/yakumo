import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { probe, openSession, type Kind } from '../apps/node/src/driver.ts'
import { getTask } from '../apps/node/src/mcp.ts'
const kind = process.argv[2] as Kind
console.log(probe(kind))
const root = await mkdtemp(join(tmpdir(), 'collab-restore-'))
const cwd = await mkdtemp(join(root, 'project-'))
const marker = 'RT' + randomBytes(6).toString('hex')
const taskId = randomUUID()
let calls = 0
let native = ''
async function round(prompt: string) {
  const session = await openSession(
    kind,
    cwd,
    [getTask],
    async () => {
      calls++
      return { taskId }
    },
    undefined,
    native,
    join(root, 'state'),
  )
  try {
    const out = await session.send(prompt)
    console.log(
      'nativeId matched',
      !native || session.nativeId === native,
      'access',
      session.access.verification,
      'chars',
      out.length,
      'calls',
      calls,
    )
    if (native) assert.equal(session.nativeId, native)
    native = session.nativeId
    assert.ok(native)
    return out.trim()
  } finally {
    await session.close()
  }
}
try {
  assert.equal(
    await round('Remember this marker, reply only with the marker, no tools: ' + marker),
    marker,
  )
  assert.equal(
    await round(
      'What was the marker in my previous message? Only output that marker without formatting. No tools.',
    ),
    marker,
  )
  assert.equal(
    await round(
      'Call the collab MCP tool get_task. Reply with only the returned taskId, without formatting.',
    ),
    taskId,
  )
  assert.ok(calls > 0)
  console.log('restore + tool OK')
} finally {
  await rm(root, { recursive: true })
}
