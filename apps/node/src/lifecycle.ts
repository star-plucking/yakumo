import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { openSession, type Kind } from './driver.ts'
import { getTask } from './mcp.ts'

const kind = process.argv[2] as Kind
const cwd = await mkdtemp(join(tmpdir(), 'collab-life-'))
let started = Promise.withResolvers<void>()
const session = await openSession(
  kind,
  cwd,
  [getTask],
  async () => ({ taskId: 'sample' }),
  (method) => {
    if (method === 'turn/start' || method === 'session/prompt') started.resolve()
  },
)
async function begin() {
  await started.promise
  await delay(400)
}
const timer = setTimeout(() => process.kill(-session.pid!, 'SIGKILL'), 90000)
try {
  if (kind === 'codex') {
    const reply = session.send('Please list all prime numbers below 1000 without using tools.')
    await begin()
    await session.steer('Change of plan. Reply only with STEER_OK and no other text.')
    assert.match(await reply, /STEER_OK/)
    console.log('turn/steer verified')
  }
  started = Promise.withResolvers()
  const interrupted = assert.rejects(
    session.send('List prime numbers below 3000 without tools.'),
    /interrupt|cancel/i,
  )
  await begin()
  await session.interrupt()
  await interrupted
  console.log('interrupt verified')
  started = Promise.withResolvers()
  const killed = assert.rejects(session.send('Reply only with PONG.'), /exited/)
  await started.promise
  process.kill(-session.pid!, 'SIGKILL')
  await killed
  assert.equal((await session.exited).signal, 'SIGKILL')
  console.log('unexpected exit verified')
} finally {
  clearTimeout(timer)
  await session.close()
  await rm(cwd, { recursive: true })
}
