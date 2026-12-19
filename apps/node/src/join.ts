import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Artifact } from '../../../packages/protocol/index.ts'
import { deviceApi, readConfig } from './client.ts'
import { transfer, folderMemory } from './files.ts'
import { serveMcp } from './mcp.ts'
import { joinTools } from './tools.ts'

const root = resolve(process.env.COLLAB_NODE_DIR ?? '.data/node')
const cfg = readConfig(root)
const [agent, dir] = process.argv.slice(2)
const path = realpathSync(dir)
const workspace = cfg.workspaces.find((w) => w.path === path)
if (!workspace || !cfg.enabled) throw new Error('请指定已授权的本机工作区')
const api = deviceApi(cfg)
async function post(path: string, body: object) {
  const r = await api(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return (await r.json()) as any
}
let binding: { handle: string; taskId: string; teamId?: string } | undefined
let joining = false
serveMcp(process.stdin, process.stdout, joinTools, async (name, args) => {
  if (name === 'join_task') {
    if (binding || joining) throw new Error('当前会话已绑定或正在加入')
    joining = true
    try {
      const result = await post('/join', { code: args.code, agent, workspaceId: workspace.id })
      binding = { handle: result.handle, taskId: result.taskId, teamId: result.teamId }
      return {
        taskId: result.taskId,
        memberId: result.memberId,
        goal: result.goal,
        revision: result.revision,
        delivery: 'pull',
      }
    } finally {
      joining = false
    }
  }
  if (!binding) throw new Error('请先使用 join_task 加入房间')
  const { handle, taskId } = binding
  const files = transfer(root, { taskId, commandId: handle }, api)
  if (name === 'publish_file') return files.publish(path, String(args.path), String(args.kind))
  const tool = (name: string) => post('/commands/' + handle + '/tool', { name, args })
  if (name === 'read_project_memory')
    return { knowledge: await tool(name), localFiles: binding.teamId ? [] : folderMemory(path) }
  if (name === 'fetch_file') {
    const f = (await tool('get_task')).artifacts.find((f: Artifact) => f.id === args.id)
    if (!f) throw new Error('附件不存在')
    return files.fetchFile(f)
  }
  const result = await tool(name)
  if (name === 'leave_task') binding = undefined
  return result
})
