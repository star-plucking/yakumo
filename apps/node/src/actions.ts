import { spawn } from 'node:child_process'
import { once } from 'node:events'
import type { Action } from '../../../packages/protocol/index.ts'
export type LocalAction = Action & { program: string; args: string[] }
export function execute(action: LocalAction, cwd: string) {
  const child = spawn(action.program, action.args, {
    cwd,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  const collect = (chunk: string) => {
    log = (log + chunk).slice(-64000)
  }
  child.stdout.setEncoding('utf8').on('data', collect)
  child.stderr.setEncoding('utf8').on('data', collect)
  const result = once(child, 'close').then(([code, signal]) => ({ code: code ?? -1, log, signal }))
  function stop() {
    if (child.pid && child.exitCode === null && child.signalCode === null)
      process.kill(-child.pid, 'SIGTERM')
  }
  return { result, stop }
}
