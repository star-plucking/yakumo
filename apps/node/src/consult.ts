import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openSession } from './driver.ts'
import type { Agent } from '../../../packages/protocol/index.ts'
import type { ModelResult } from '../../../packages/protocol/coordination.ts'

// A fresh read-only session for each independent opinion. No task tools, workspace or chat history.
export async function consult(
  agent: Agent,
  prompt: string,
  signal: AbortSignal,
  web = false,
  driver = openSession,
): Promise<ModelResult> {
  signal.throwIfAborted()
  if (web && agent !== 'codex') throw Error('联网取证需要 Codex')
  const dir = mkdtempSync(join(tmpdir(), 'yk-consult-'))
  let tokens: number | undefined
  try {
    const session = await driver(
      agent,
      dir,
      [],
      async () => {
        throw Error('独立会话禁止派工')
      },
      (_, __, frame) => {
        if (frame?.tokens) tokens = (tokens ?? 0) + frame.tokens.total
      },
      '',
      dir,
      true,
      false,
      web,
    )
    const abort = () => {
      void session.interrupt().catch(() => {})
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      signal.throwIfAborted()
      const text = await session.send(prompt)
      signal.throwIfAborted()
      return { text, tokens }
    } finally {
      signal.removeEventListener('abort', abort)
      await session.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
