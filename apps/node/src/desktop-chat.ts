import brand from '../../../packages/protocol/brand.json' with { type: 'json' }
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { readConfig, deviceApi } from './client.ts'
import { serveMcp } from './mcp.ts'
import { joinTools } from './tools.ts'

const root = resolve(process.env.COLLAB_NODE_DIR ?? '.data/node')
const connections = new Map<string, string>()
// Desktop reuses a single stdio server across chats. A join is never a global "current room".
const allowed = [
  'join_task',
  'get_task',
  'list_members',
  'read_inbox',
  'send_message',
  'submit_result',
  'leave_task',
]
const tools = joinTools
  .filter((t) => allowed.includes(t.name))
  .map((t) => {
    if (t.name === 'join_task')
      return {
        ...t,
        description:
          '只在用户提供 ' +
          brand.name +
          ' 邀请码并要求加入时使用。返回的 connection 只供本次聊天后续收发消息使用。',
      }
    const schema = t.inputSchema as { properties: Record<string, object>; required?: string[] }
    return {
      ...t,
      inputSchema: {
        ...schema,
        properties: {
          ...schema.properties,
          connection: { type: 'string', description: '本次聊天调用 join_task 返回的 connection' },
        },
        required: [...(schema.required ?? []), 'connection'],
      },
    }
  })

serveMcp(process.stdin, process.stdout, tools, async (name, args) => {
  const cfg = readConfig(root)
  if (!cfg.enabled) throw new Error('此助手已解除绑定')
  const api = deviceApi(cfg)
  const post = async (path: string, body: object) =>
    (
      await api(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).json() as Promise<any>
  if (name === 'join_task') {
    const { handle, taskId, memberId, goal, revision } = await post('/join', {
      code: args.code,
      agent: 'claude',
      desktop: true,
      workspaceIds: cfg.workspaces.map((w) => w.id),
    })
    const connection = randomUUID()
    connections.set(connection, handle)
    return { connection, taskId, memberId, goal, revision, delivery: 'pull' }
  }
  const { connection, ...input } = args
  const key = String(connection)
  const handle = connections.get(key)
  if (!handle) throw new Error('请在本聊天中先调用 join_task，并使用返回的 connection')
  const result = await post('/commands/' + handle + '/tool', { name, args: input })
  if (name === 'leave_task') connections.delete(key)
  return result
})
