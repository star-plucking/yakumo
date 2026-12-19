import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void }
export type Notice = (method: string, params: any) => void

export function connect(
  program: string,
  args: string[],
  cwd: string,
  onNotice: Notice,
  dshMode = 'danger-full-access',
) {
  const child = spawn(program, args, {
    cwd,
    detached: true,
    env: program === 'dsh' ? { ...process.env, DSH_PERMISSION_MODE: dshMode } : process.env,
  })
  const pending = new Map<number, Pending>()
  let id = 0
  let failure: Error | undefined
  const exit = Promise.withResolvers<{ code: number | null; signal: string | null }>()
  const send = (msg: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  function fail(err: Error) {
    failure = err
    for (const call of pending.values()) call.reject(err)
    pending.clear()
  }
  child.once('error', fail)
  child.stdin.on('error', fail)
  child.stderr.resume()
  child.once('close', (code, signal) => {
    fail(failure ?? new Error(program + ' exited: ' + (signal ?? code)))
    exit.resolve({ code, signal })
  })
  createInterface({ input: child.stdout }).on('line', (line) => {
    const { method, params, id, result, error } = JSON.parse(line)
    if (method) {
      if (id == null) onNotice(method, params)
      else send({ id, error: { code: -32601, message: 'Unsupported client request: ' + method } })
      return
    }
    const call = pending.get(id)
    if (!call) return
    pending.delete(id)
    if (error) call.reject(new Error(error.message))
    else call.resolve(result)
  })
  function request(method: string, params: object) {
    if (failure) return Promise.reject(failure)
    return new Promise<any>((resolve, reject) => {
      pending.set(++id, { resolve, reject })
      send({ id, method, params })
    })
  }
  function notify(method: string, params: object) {
    send({ method, params })
  }
  async function close() {
    child.stdin.end()
    const timer = setTimeout(() => {
      if (child.pid) process.kill(-child.pid, 'SIGKILL')
    }, 5000)
    const status = await exit.promise
    clearTimeout(timer)
    return status
  }
  return { request, notify, close, exited: exit.promise, pid: child.pid }
}
