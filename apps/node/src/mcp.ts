import brand from '../../../packages/protocol/brand.json' with { type: 'json' }
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'

export type Tool = { name: string; description: string; inputSchema: object }
export type ToolCall = (name: string, args: Record<string, unknown>) => Promise<unknown>
export const getTask: Tool = {
  name: 'get_task',
  description: 'Get this ' + brand.name + ' task and current revision.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
}

export async function bridge(tools: Tool[], call: ToolCall) {
  const folder = await mkdtemp(join(tmpdir(), 'collab-mcp-'))
  const path = join(folder, 'rpc')
  const server = createServer((socket) => serveMcp(socket, socket, tools, call))
  server.listen(path)
  await once(server, 'listening')
  return {
    config: { command: process.execPath, args: [join(import.meta.dirname, 'stdio.ts'), path] },
    async close() {
      server.close()
      await rm(folder, { recursive: true })
    },
  }
}

export function serveMcp(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  tools: Tool[],
  call: ToolCall,
) {
  const lines = createInterface({ input })
  lines.on('line', async (line) => {
    const { method, id, params } = JSON.parse(line)
    if (id == null) return
    const reply = (payload: object) =>
      output.write(JSON.stringify({ jsonrpc: '2.0', id, ...payload }) + '\n')
    if (method === 'initialize')
      return reply({
        result: {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'collab', version: '0.7.1' },
        },
      })
    if (method === 'ping') return reply({ result: {} })
    if (method === 'tools/list') return reply({ result: { tools } })
    if (method !== 'tools/call' || !tools.some((t) => t.name === params.name))
      return reply({ error: { code: -32601, message: 'Unknown method or tool' } })
    try {
      const data = await call(params.name, params.arguments ?? {})
      reply({ result: { content: [{ type: 'text', text: JSON.stringify(data) }] } })
    } catch (error) {
      reply({ result: { isError: true, content: [{ type: 'text', text: String(error) }] } })
    }
  })
}
