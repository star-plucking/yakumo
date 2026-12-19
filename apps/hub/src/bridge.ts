import { randomUUID } from 'node:crypto'
import type { WebSocket } from 'ws'
import { check } from './store.ts'

export function nodeBridge(peers: Map<string, { ws: WebSocket }>) {
  const waiting = new Map<string, { ws: WebSocket; finish: (value: unknown, error?: string) => void }>()
  async function ask(
    nodeId: string,
    op: string,
    args: object,
    timeout = 20000,
    signal?: AbortSignal,
  ): Promise<any> {
    const ws = peers.get(nodeId)?.ws
    check(ws && ws.readyState === 1, '来源设备离线', 409)
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      function finish(value: unknown, error?: string) {
        signal?.removeEventListener('abort', cancel)
        clearTimeout(timer)
        waiting.delete(id)
        if (error) reject(Object.assign(new Error(error), { statusCode: 409 }))
        else resolve(value)
      }
      const cancel = () => finish(null, '操作已停止')
      signal?.addEventListener('abort', cancel, { once: true })
      const timer = setTimeout(() => finish(null, '执行端未及时应答'), timeout)
      waiting.set(id, { ws, finish })
      ws.send(JSON.stringify({ type: 'request', id, op, args }))
    })
  }
  function reply(ws: WebSocket, msg: any) {
    const call = waiting.get(msg.id)
    if (call?.ws === ws) call.finish(msg.value, msg.error)
  }
  function offline(ws: WebSocket) {
    for (const call of waiting.values()) if (call.ws === ws) call.finish(null, '来源设备已离线')
  }
  return { ask, reply, offline }
}
