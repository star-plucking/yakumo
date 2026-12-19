import { createServer, createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { chmodSync, existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

export function serveLocal(root: string, handle: (r: any) => Promise<unknown>) {
  const path = join(root, 'assistant.sock')
  if (existsSync(path)) unlinkSync(path)
  const server = createServer((socket) => {
    createInterface({ input: socket }).once('line', async (line) => {
      try {
        socket.end(JSON.stringify({ result: await handle(JSON.parse(line)) }) + '\n')
      } catch (e) {
        socket.end(JSON.stringify({ error: (e as Error).message }) + '\n')
      }
    })
  })
  server.listen(path, () => chmodSync(path, 0o600))
  return server
}
export function localCall(root: string, data: object): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(join(root, 'assistant.sock'))
    socket.once('error', reject)
    socket.once('connect', () => {
      socket.write(JSON.stringify(data) + '\n')
      createInterface({ input: socket }).once('line', (line) => {
        const { result, error } = JSON.parse(line)
        if (error) reject(new Error(error))
        else resolve(result)
      })
    })
  })
}
