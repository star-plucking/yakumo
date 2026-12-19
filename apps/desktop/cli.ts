import { spawn, execFileSync, spawnSync } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { hostname, userInfo } from 'node:os'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import brand from '../../packages/protocol/brand.json' with { type: 'json' }
import { agents, type Agent } from '../../packages/protocol/index.ts'
import { localCall } from '../node/src/ipc.ts'
import { readConfig, saveConfig } from '../node/src/client.ts'
import { probe } from '../node/src/driver.ts'

const root = resolve(process.env.COLLAB_NODE_DIR ?? '.data/node')
const args = process.argv.slice(2)
function option(name: string) {
  const i = args.indexOf(name)
  if (i >= 0) return args.splice(i, 2)[1]
}
const project = option('--project'),
  alias = option('--alias'),
  taskId = option('--room')
const print = args.includes('--print')
const [command, arg, extra] = args.filter((x) => x !== '--print')
const call = (op: string, data: object = {}) => localCall(root, { op, ...data })
function open(url: string) {
  if (print) console.log(url)
  else spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref()
}
function folder(title: string) {
  const result = spawnSync(
    'zenity',
    ['--file-selection', '--directory', '--title=' + brand.name + ' · ' + title],
    {
      encoding: 'utf8',
    },
  )
  if (result.status !== 0) process.exit(0)
  return result.stdout.replace(/\n$/, '')
}
async function connect() {
  if (existsSync(join(root, 'config.json')) && readConfig(root).enabled)
    throw new Error('该用户已配对，请运行 collab status')
  const url = new URL(arg).origin
  if (!url.startsWith('https://')) throw new Error('请使用 HTTPS 地址')
  const enabled = extra
    ? (extra.split(',') as Agent[])
    : agents
        .filter((k) => k !== 'zcode' || process.env.COLLAB_ZCODE_CLI)
        .filter((k) => !probe(k).blocked)
  if (enabled.some((k) => !agents.includes(k))) throw new Error('未知客户端')
  const proof = randomBytes(32).toString('hex')
  async function post(path: string, data: object) {
    const res = await fetch(url + '/api/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
    if (!res.ok) throw new Error(((await res.json()) as any).error)
    return res.json() as Promise<any>
  }
  const { id, code } = await post('device-pairings', {
    proof,
    name: hostname(),
    account: userInfo().username,
    agents: enabled,
  })
  console.log('设备核对码', code, '请在网页确认', url + '/#pair/' + code)
  if (!print) open(url + '/#pair/' + code)
  while (true) {
    await delay(2000)
    const result = await post('device-poll', { id, proof })
    if (result.pending) continue
    mkdirSync(root, { mode: 0o700, recursive: true })
    saveConfig(root, { ...result, url, secret: proof, enabled: true, agents: enabled, workspaces: [] })
    console.log('已绑定', result.owner)
    if (process.env.COLLAB_INSTALL_ROOT)
      execFileSync(join(process.env.COLLAB_INSTALL_ROOT, 'scripts/install-services.sh'), ['laptop'], {
        stdio: 'inherit',
      })
    break
  }
}
async function main() {
  if (command === 'review-mcp') {
    // Never take a Hub credential from the repository being reviewed.
    const nodeDir = process.env.COLLAB_NODE_DIR ?? resolve(import.meta.dirname, '../../.data/node')
    return (await import('./review.ts')).reviewMcp(nodeDir)
  }
  if (command === 'connect') return connect()
  if (command === 'login') return open((await call('login')).url)
  if (command === 'inbox') {
    const path = join(root, 'inbox')
    mkdirSync(path, { recursive: true, mode: 0o700 })
    return open(path)
  }
  if (command === '--help' || command === 'help') {
    console.log(
      brand.name +
        ' · 桌面助手\n' +
        brand.slogan +
        '\n\ncollab . [--project 项目] [--alias 别名] [--room 房间ID] [--print]\ncollab connect https://中心机:9443 [codex,dsh]\ncollab share <房间ID> <目录> | unshare <共享ID>\ncollab review-mcp · 无需配对的单机联审\ncollab login · 免密账号从已绑定的助手登录\ncollab inbox | status | pause | resume | stop 成员ID | trees | remove-tree 成员ID | unbind',
    )
    return
  }
  if (['status', 'pause', 'resume', 'trees', 'remove-tree', 'stop', 'unbind'].includes(command)) {
    if (command === 'unbind' && arg !== '--yes') throw new Error('确认解绑请运行 collab unbind --yes')
    console.log(JSON.stringify(await call(command, { id: arg })))
    return
  }
  if (command === 'unshare') {
    console.log(await call('unshare', { id: arg }))
    return
  }
  if (command === 'share') {
    const result = await call('share', { taskId: arg.split('#').at(-1), path: resolve(extra) })
    console.log('已共享', result.alias, result.id)
    return
  }
  if (command?.startsWith('collab://')) {
    const u = new URL(command)
    const [, hub, id] = u.pathname.split('/')
    const status = await call('status')
    if (
      u.hostname !== 'link' ||
      hub !== createHash('sha256').update(status.url).digest('hex') ||
      !/^[a-f0-9]{64}$/.test(id)
    )
      throw new Error('中心地址或本机链接不匹配')
    const info = await call('claim', { id })
    if (info.kind === 'share') {
      const path = folder('共享此目录给房间 · ' + info.goal.slice(0, 50))
      await call('share', { taskId: info.taskId, path })
    }
    const path = info.kind === 'choose' ? folder('选择工作目录') : undefined
    await call('confirm', { id, path })
    return
  }
  if (command === 'choose-room') {
    const id = execFileSync('zenity', ['--entry', '--title=' + brand.name, '--text=输入房间链接或 ID'], {
      encoding: 'utf8',
    })
      .trim()
      .split('#')
      .at(-1)
    return open((await call('open', { path: folder('选择本机项目'), taskId: id })).url)
  }
  const path = command === 'choose' || !command ? folder('选择工作目录') : resolve(command)
  open((await call('open', { path, project, alias, taskId })).url)
}
main().catch((e) => {
  console.error(
    brand.name,
    e.code === 'ENOENT' ? '执行端尚未就绪，请查看 systemctl --user status collab-node' : e.message,
  )
  process.exitCode = 1
})
