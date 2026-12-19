import { mkdirSync, existsSync, realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { readConfig, saveConfig, startNode } from './client.ts'
import { baseline } from './files.ts'
import { agents, type Agent } from '../../../packages/protocol/index.ts'
import { probe } from './driver.ts'

const root = resolve(process.env.COLLAB_NODE_DIR ?? '.data/node')
const [action, ...args] = process.argv.slice(2)
if (action === 'pair') {
  const [url, code, name, agent] = args
  if (!url.startsWith('https://') || !(agents.includes(agent as Agent) || agent === 'none'))
    throw new Error('请提供 HTTPS 地址和已支持的客户端')
  if (existsSync(join(root, 'config.json'))) throw new Error('数据目录已配对')
  const response = await fetch(url + '/api/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, name }),
  })
  if (!response.ok) throw new Error(await response.text())
  const auth = (await response.json()) as { id: string; owner: string; secret: string; version: number }
  mkdirSync(root, { recursive: true, mode: 0o700 })
  saveConfig(root, {
    ...auth,
    url,
    enabled: true,
    agents: agent === 'none' ? [] : [agent as Agent],
    workspaces: [],
  })
  console.log('已配对', auth.id)
} else if (action === 'register') {
  const cfg = readConfig(root)
  const [project, alias, dir] = args
  const path = realpathSync(dir)
  const w = cfg.workspaces.find((w) => w.path === path)
  if (w) Object.assign(w, { project, alias, base: baseline(path) })
  else cfg.workspaces.push({ project, alias, path, base: baseline(path), id: randomUUID() })
  saveConfig(root, cfg)
  console.log('已登记', project, alias)
} else if (action === 'enable' || action === 'manager') {
  const cfg = readConfig(root)
  for (const name of args) {
    const kind = name as Agent
    if (!agents.includes(kind)) throw new Error('未知客户端 ' + kind)
    console.log(probe(kind))
    if (!cfg.agents.includes(kind)) cfg.agents.push(kind)
    if (action === 'manager') cfg.manager = kind
  }
  saveConfig(root, cfg)
} else if (action === 'action') {
  const cfg = readConfig(root)
  const [project, alias, id, version, program, ...argv] = args
  const w = cfg.workspaces.find((w) => w.project === project && w.alias === alias)
  if (!w || !id || !version || !program?.startsWith('/'))
    throw new Error('action <项目> <别名> <动作 ID> <版本> <程序绝对路径> [固定参数]')
  cfg.actions ??= []
  const old = cfg.actions.find((a) => a.id === id && a.workspaceId === w.id)
  const next = { id, workspaceId: w.id, version, program: realpathSync(program), args: argv }
  if (
    old &&
    old.version === version &&
    (old.program !== next.program || JSON.stringify(old.args) !== JSON.stringify(argv))
  )
    throw new Error('命令变化时请更新动作版本')
  if (old) Object.assign(old, next)
  else cfg.actions.push(next)
  saveConfig(root, cfg)
  console.log('已登记动作', project, alias, id, version)
} else if (action === 'start') {
  const node = startNode(root)
  process.once('SIGTERM', () => node.close())
  process.once('SIGINT', () => node.close())
} else throw new Error('pair / register / enable / manager / action / start')
