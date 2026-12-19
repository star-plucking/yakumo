import { resendReviews } from './review-sync.ts'
import { consult } from './consult.ts'
import { randomUUID as uid } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir, homedir } from 'node:os'
import { discoverNative, codexSkills, resolveNative } from './native-skills.ts'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openSession, probe, type Session } from './driver.ts'
import { activityBuffer, fileActivity } from './activity.ts'
import { messageFiles } from './message-files.ts'
import { folderMemory, transfer, applyPatch, baseline, type LocalWorkspace } from './files.ts'
import { toolsFor, promptFor, management, supervisorPrompt } from './tools.ts'
import type {
  AgentGrant,
  TeamShare,
  Runtime,
  Agent,
  Artifact,
  Command,
  Receipt,
  Stage,
} from '../../../packages/protocol/index.ts'

import { directories } from './directories.ts'
import { readQuota } from './quota.ts'
import { download, putFile } from './transfer.ts'
import { changes, makePatch } from './changes.ts'
import { digest } from './files.ts'
import { reviewSources } from './review-source.ts'
import { freezeProject, inspectProject } from './project-review.ts'
import { reviewProject, type ProjectInquiry } from './review-session.ts'
import { chooseResponders } from './moderator.ts'
import { serveLocal } from './ipc.ts'
import { workspaceManager, describe, registerWorkspace } from './workspace.ts'
import { execute, type LocalAction } from './actions.ts'
export type Config = {
  paused?: boolean
  manager?: Agent
  actions?: LocalAction[]
  url: string
  id: string
  owner: string
  secret: string
  version: number
  enabled: boolean
  agents: Agent[]
  workspaces: LocalWorkspace[]
}
export const saveConfig = (root: string, cfg: Config) =>
  writeFileSync(join(root, 'config.json'), JSON.stringify(cfg, null, 2), { mode: 0o600 })
export const readConfig = (root: string): Config =>
  JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))
export function authorize(cfg: Config, cmd: Command, grant?: AgentGrant, share?: TeamShare) {
  if (
    cmd.execution &&
    (cmd.role !== 'peer' ||
      cmd.type !== 'run.start' ||
      cmd.general ||
      cmd.action ||
      cmd.review ||
      cmd.grant ||
      cmd.execution.by !== cfg.owner ||
      cfg.paused ||
      cmd.depth !== 0 ||
      cmd.inputs.length ||
      cmd.steer ||
      !['once', 'room'].includes(cmd.execution.scope) ||
      (cmd.execution.scope === 'room' && !cmd.execution.grantId) ||
      (cmd.team && share?.mode !== 'work'))
  )
    throw Error('本机执行权限不匹配或已撤回')
  if (
    cmd.bot &&
    (cmd.agent !== (cmd.bot.agent ?? 'codex') ||
      (cmd.bot.temporary && cmd.agent !== 'codex') ||
      cmd.general ||
      cmd.grant ||
      cmd.action)
  )
    throw new Error('角色与运行端不匹配')
  if (
    cmd.team &&
    (!share ||
      cmd.general ||
      cmd.action ||
      cmd.grant ||
      cfg.paused ||
      (cmd.bot?.temporary ? cmd.bot.sourceBotId : cmd.bot?.id) !== share.botId ||
      (cmd.bot?.temporary && !share.allowForks && cmd.principalId !== cfg.owner) ||
      cmd.team.id !== share.teamId ||
      cmd.team.shareId !== share.id ||
      cmd.team.project !== share.project ||
      cfg.owner !== share.owner ||
      cfg.id !== share.nodeId ||
      cfg.version !== share.version ||
      cmd.workspaceId !== share.workspaceId ||
      cmd.agent !== share.agent ||
      cmd.project !== share.localProject ||
      (cmd.role === 'peer'
        ? cmd.inputs.length > 0
        : share.mode !== 'work' || !['lead', 'worker'].includes(cmd.role)))
  )
    throw new Error('团队共享已失效或使用范围不匹配')
  if (cmd.grant && (!grant || !matchesGrant(cfg, cmd, grant))) throw new Error('任务内授权无效或不匹配')
  const workspace =
    cmd.general &&
    cmd.workspaceId === '@general' &&
    cmd.project === '@general' &&
    cfg.manager === cmd.agent
      ? { id: '@general', project: '@general', alias: '总聊', base: '', path: '' }
      : cfg.workspaces.find((w) => w.id === cmd.workspaceId && w.project === cmd.project)
  const allowed =
    cmd.agent === 'action'
      ? !!cmd.action &&
        cfg.actions?.some(
          (a) =>
            a.id === cmd.action!.id &&
            a.version === cmd.action!.version &&
            a.workspaceId === cmd.workspaceId,
        )
      : cfg.agents.includes(cmd.agent) && !cmd.action
  if (
    !cfg.enabled ||
    (!cmd.team && !cmd.grant && cmd.principalId !== cfg.owner) ||
    cmd.policyVersion !== cfg.version ||
    cmd.nodeId !== cfg.id ||
    !workspace ||
    !allowed
  )
    throw new Error('设备授权、策略版本或工作区不匹配')
  return workspace
}
function matchesGrant(cfg: Config, cmd: Command, g: AgentGrant) {
  return (
    cmd.role === 'worker' &&
    g.id === cmd.grant?.id &&
    g.owner === cfg.owner &&
    g.principal === cmd.principalId &&
    g.taskId === cmd.taskId &&
    g.memberId === cmd.memberId &&
    g.workspaceId === cmd.workspaceId &&
    g.nodeId === cfg.id &&
    cmd.agent === g.agent &&
    g.version === cfg.version
  )
}
type Slot = {
  activity?: ReturnType<typeof activityBuffer>
  action?: ReturnType<typeof execute>
  session?: Session
  active?: Command
  queue: Command[]
  stop?: Command
  work: string
  steered: Command[]
  running?: Promise<void>
}
export type Driver = typeof openSession

export function startNode(
  root: string,
  driver: Driver = openSession,
  route: typeof chooseResponders = chooseResponders,
) {
  const cfg = readConfig(root)
  if (!cfg.enabled) throw new Error('授权已撤销')
  const db = new DatabaseSync(join(root, 'node.sqlite'))
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS commands(id TEXT PRIMARY KEY,stage TEXT);
    CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY,data TEXT);
    CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY,member TEXT,data TEXT);
    CREATE TABLE IF NOT EXISTS team_shares(id TEXT PRIMARY KEY,data TEXT);
    CREATE TABLE IF NOT EXISTS identity_notes(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE IF NOT EXISTS bindings(member TEXT PRIMARY KEY,agent TEXT,native TEXT,cwd TEXT,role TEXT);
  `)
  function permission(cmd: Command) {
    const g = cmd.grant ? db.prepare('SELECT data FROM grants WHERE id=?').get(cmd.grant.id) : undefined
    const share = cmd.team
      ? db.prepare('SELECT data FROM team_shares WHERE id=?').get(cmd.team.shareId)
      : undefined
    return authorize(
      cfg,
      cmd,
      g ? JSON.parse(String(g.data)) : undefined,
      share ? JSON.parse(String(share.data)) : undefined,
    )
  }
  const discover = () =>
    cfg.agents.map((kind) =>
      driver === openSession
        ? probe(kind)
        : { kind, version: 'fixture', delivery: kind === 'codex' ? 'steer' : 'queue' },
    )
  let runtimes: Runtime[] = discover()
  const workspaces = () => cfg.workspaces.map(describe)
  const trees = workspaceManager(db, root)
  const confirmations = new Map<string, (error?: string) => void>()
  const slots = new Map<string, Slot>()
  const receiving = new Set<Promise<void>>()
  let ws: WebSocket
  let ready = false
  let passwordless = false
  let closed = false
  let reconnect: NodeJS.Timeout
  let heartbeat: NodeJS.Timeout
  let lastPong = 0
  const write = (data: object) => ws.send(JSON.stringify(data))
  const api = deviceApi(cfg)
  const folders = directories(db, api, root, trees.busy)
  let catalog: Awaited<ReturnType<typeof discoverNative>> = new Map()
  let scanning: Promise<void> | undefined
  let lastInventory = ''
  async function reportSkills() {
    const isNative = driver === openSession
    let error: string | undefined
    try {
      catalog = await discoverNative(
        cfg.workspaces,
        isNative ? homedir() : root,
        isNative && runtimes.some((r) => r.kind === 'codex' && !r.blocked) ? codexSkills : undefined,
      )
    } catch {
      catalog.clear()
      error = '读取本机技能失败，请检查技能目录和客户端后刷新'
    }
    const items = [...catalog.values()].map(({ path, ...info }) => info)
    const data = JSON.stringify({ type: 'native.skills', items, error })
    if (ready && ws.readyState === WebSocket.OPEN && lastInventory !== data) {
      ws.send(data)
      lastInventory = data
    }
  }
  function refreshNative() {
    scanning ??= reportSkills().finally(() => {
      scanning = undefined
    })
    return scanning
  }
  const refreshTimer = setInterval(() => {
    if (ready && cfg.enabled) {
      void refreshNative()
      void resendReviews(root, cfg, api)
    }
  }, 180000)
  async function invoke(current: Command, name: string, args: Record<string, unknown>) {
    const response = await api('/commands/' + current.commandId + '/tool', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, args }),
    })
    return response.json()
  }
  function persist(cmd: Command, slot: Slot) {
    if (!cmd.general && !cmd.execution && !cmd.observe && slot.session?.nativeId)
      db.prepare('INSERT OR REPLACE INTO bindings VALUES(?,?,?,?,?)').run(
        cmd.memberId,
        cmd.agent,
        slot.session.nativeId,
        slot.work,
        cmd.role,
      )
  }
  function report(commandId: string, data: Omit<Receipt, 'id' | 'commandId'>) {
    if (!cfg.enabled) return
    const r: Receipt = { id: uid(), commandId, ...data }
    db.exec('BEGIN')
    if (r.stage) db.prepare('UPDATE commands SET stage=? WHERE id=?').run(r.stage, commandId)
    db.prepare('INSERT INTO outbox VALUES(?,?)').run(r.id, JSON.stringify(r))
    db.exec('COMMIT')
    if (ready && ws.readyState === WebSocket.OPEN) write({ type: 'receipt', receipt: r })
  }
  const stage = (cmd: Command, stage: Stage, text?: string) => report(cmd.commandId, { stage, text })
  for (const row of db
    .prepare("SELECT id FROM commands WHERE stage NOT IN ('completed','failed','stopped','unknown')")
    .all())
    report(String(row.id), { stage: 'unknown', text: '执行端重启，需核对工作区后再派工' })
  async function perform(slot: Slot, cmd: Command) {
    const workspace = permission(cmd)
    if (!cmd.general && describe(workspace).missing) throw new Error('登记工作区不存在，请重新选择目录')
    if (cmd.nativeSkills?.length && (!catalog.size || scanning)) await refreshNative()
    const restricted = !!cmd.observe || (cmd.role === 'peer' && !cmd.execution)
    const { native, prefix } =
      cmd.agent === 'action'
        ? { native: [], prefix: '' }
        : resolveNative(
            catalog,
            workspace.id,
            cmd.agent,
            cmd.nativeSkills ?? [],
            !restricted && !cmd.review,
          )
    if (cmd.review) {
      const { prompt, initial } = (await invoke(cmd, 'review_context', {})) as {
        prompt: string
        initial?: ProjectInquiry
      }
      if (slot.stop || closed || !cfg.enabled) return
      const ask = async (message: string) => {
        if (cmd.agent === 'action') throw new Error('请选择评审智能体')
        if (slot.stop || closed || !cfg.enabled) throw Error('评审已停止')
        const dir = mkdtempSync(join(tmpdir(), 'sc-review-'))
        try {
          slot.session = await driver(
            cmd.agent,
            dir,
            [],
            async () => {
              throw new Error('评审不执行工作区操作')
            },
            (_method, _info, frame) => {
              if (frame) slot.activity?.add(frame)
            },
            '',
            dir,
            true,
          )
          if (slot.stop || closed || !cfg.enabled) throw Error('评审已停止')
          return await slot.session.send(prefix + message)
        } finally {
          await release(slot)
          rmSync(dir, { recursive: true })
        }
      }
      stage(cmd, 'accepted', '独立会话已收到代码快照')
      const text = initial
        ? await reviewProject(
            prompt,
            initial,
            cmd.agent === 'zcode' ? 120000 : 210000,
            async (request) => {
              const result = (await invoke(cmd, 'review_inspect', { request })) as {
                windows: { path: string }[]
              }
              if (result.windows.length)
                slot.activity?.add(
                  fileActivity(
                    'snapshot',
                    result.windows.map((w) => w.path),
                  ),
                )
              return result
            },
            ask,
          )
        : await ask(prompt)
      slot.activity?.flush()
      if (!slot.stop && !closed) stage(cmd, 'completed', text)
      return
    }
    const chatDir = join(root, 'clients', cmd.memberId, 'discussion')
    if (cmd.execution || cmd.observe) await release(slot)
    const binding =
      cmd.general || cmd.execution || cmd.observe
        ? undefined
        : db
            .prepare('SELECT native,cwd,role FROM bindings WHERE member=? AND agent=?')
            .get(cmd.memberId, cmd.agent)
    if (restricted) {
      mkdirSync(chatDir, { recursive: true, mode: 0o700 })
      slot.work = chatDir
    } else if (cmd.execution) slot.work = workspace.path
    else if (binding && !slot.session) slot.work = String(binding.cwd)
    const files = transfer(root, cmd, api)
    const inputs = await Promise.all(cmd.inputs.map(files.fetchFile))
    const attachment = await messageFiles(cmd, files.fetchFile)
    if (cmd.attachments?.length)
      slot.activity?.add(
        fileActivity(
          'attach',
          cmd.attachments.map((f) => f.name),
        ),
      )
    const patch = cmd.inputs.findIndex((f) => f.kind === 'patch')
    if (patch >= 0) {
      const dir = join(root, 'runs', cmd.memberId)
      mkdirSync(dir, { recursive: true })
      const work = join(dir, cmd.runId)
      const dest = applyPatch(workspace.path, work, cmd.inputs[patch], inputs[patch].path)
      slot.activity?.add(fileActivity('patch', [cmd.inputs[patch].name]))
      await release(slot)
      slot.work = dest
      report(cmd.commandId, { work: { mode: 'patch', base: cmd.inputs[patch].base, dirty: false } })
    } else if (!cmd.general && !restricted && !slot.work.startsWith(join(root, 'runs') + '/')) {
      const location = await trees.acquire(
        binding || cmd.execution ? { ...cmd, placement: 'queue' } : cmd,
        workspace,
        () => !!slot.stop || !cfg.enabled || closed,
        () => stage(cmd, 'pending', '等待其他任务释放工作区'),
      )
      if (!location) return
      slot.work = location.path
      report(cmd.commandId, { work: location.work })
    }
    if (slot.stop || !cfg.enabled || closed) return
    if (cmd.agent === 'action') {
      const registered = cfg.actions!.find(
        (a) =>
          a.workspaceId === cmd.workspaceId &&
          a.id === cmd.action!.id &&
          a.version === cmd.action!.version,
      )!
      slot.action = execute(registered, slot.work)
      stage(cmd, 'accepted', '开始执行 ' + registered.id)
      const { code, signal, log } = await slot.action.result
      slot.action = undefined
      if (slot.stop || closed || !cfg.enabled) return
      const text =
        registered.id + ' · ' + registered.version + ' · 退出码 ' + code + (signal ? ' · ' + signal : '')
      await files.upload(
        Buffer.from([text, '输入 ' + cmd.inputs.map((i) => i.sha256).join(' '), log].join('\n')),
        'action-' + cmd.runId.slice(0, 8) + '.txt',
        'report',
        baseline(slot.work),
      )
      report(cmd.commandId, {
        stage: code === 0 ? 'completed' : 'failed',
        exitCode: code,
        text: text + '\n' + log.slice(-1500),
      })
      return
    }
    if (binding && binding.role !== cmd.role) await release(slot)
    const context = cmd.general ? undefined : await invoke(cmd, 'get_context', {})
    if (slot.stop || closed || !cfg.enabled) return
    if (cmd.execution) permission(cmd)
    if (!slot.session) {
      const session = await driver(
        cmd.agent,
        slot.work,
        cmd.general
          ? management
          : cmd.observe
            ? toolsFor('peer', true).filter(
                (t) => !['send_message', 'save_project_memory'].includes(t.name),
              )
            : toolsFor(
                cmd.role,
                !!cmd.team,
                cmd.agent === 'codex' &&
                  (!cmd.team ||
                    cmd.principalId === cfg.owner ||
                    !!db
                      .prepare(
                        "SELECT 1 FROM team_shares WHERE id=? AND json_extract(data,'$.allowForks')=1",
                      )
                      .get(cmd.team.shareId)),
              ),
        async (name, args) => {
          const current = slot.active
          if (!current || slot.stop || !cfg.enabled) throw new Error('会话已停止')
          const activeFiles = transfer(root, current, api)
          if (name === 'read_project_memory' && !current.general)
            return {
              knowledge: await invoke(current, name, args),
              localFiles: current.team ? [] : folderMemory(workspace.path),
            }
          if (name === 'publish_file')
            return activeFiles.publish(slot.work, String(args.path), String(args.kind))
          if (name === 'fetch_file') {
            const data = (await invoke(current, 'get_task', {})) as { artifacts: Artifact[] }
            const f = data.artifacts.find((f) => f.id === args.id)
            if (!f) throw new Error('找不到附件')
            return activeFiles.fetchFile(f)
          }
          return invoke(current, name, args)
        },
        (method, _info, frame) => {
          if (frame) slot.activity?.add(frame)
          if ((method === 'turn/start' || method === 'print/accepted') && slot.active) {
            persist(slot.active, slot)
            if (method === 'print/accepted' && slot.session)
              report(slot.active.commandId, { access: slot.session.access })
            stage(slot.active, 'accepted', '会话已接收')
          }
          if (method === 'session/update' && slot.active && !accepted.has(slot.active.commandId)) {
            accepted.add(slot.active.commandId)
            stage(slot.active, 'accepted', '会话已响应')
          }
        },
        binding && binding.role === cmd.role && binding.cwd === slot.work ? String(binding.native) : '',
        join(root, 'clients', cmd.memberId),
        false,
        restricted,
      )
      slot.session = session
      persist(cmd, slot)
      session.exited.then(() => {
        if (slot.session === session) {
          slot.session = undefined
          void session.close()
        }
      })
    }
    if (slot.stop || !cfg.enabled || closed) return
    report(cmd.commandId, { access: slot.session.access })
    const prompt = cmd.general
      ? supervisorPrompt(await invoke(cmd, 'get_overview', {}), cmd.prompt)
      : promptFor(cmd.observe ? { ...cmd, role: 'peer' } : cmd, slot.work, inputs, {
          ...(context as object),
          localFiles: cmd.team ? [] : folderMemory(workspace.path),
        })
    if (slot.stop || closed || !cfg.enabled) return
    const methods = cmd.skills?.length
      ? '以下技能只规定处理方法，不增加权限。遵循本轮目标和房间规则。\n' +
        JSON.stringify(
          cmd.skills.map((x) => ({ name: x.name, version: x.version, instructions: x.instructions })),
        ) +
        '\n'
      : ''
    if (cmd.execution) {
      await invoke(cmd, 'check_execution', {})
      if (slot.stop || closed || !cfg.enabled) return
    }
    const text = await slot.session.send(
      prefix + methods + attachment.context + prompt,
      native,
      attachment.images,
    )
    if (cmd.role === 'peer' && !text.trim() && !slot.stop)
      throw Error('客户端未返回文字，请查看运行记录后重试')
    persist(cmd, slot)
    slot.activity?.flush()
    if (!slot.stop && !closed) stage(cmd, 'completed', text)
  }
  const accepted = new Set<string>()
  async function release(slot: Slot) {
    const session = slot.session
    slot.session = undefined
    if (session) await session.close()
  }
  async function pump(slot: Slot) {
    while (ready && slot.queue.length && !slot.stop && cfg.enabled && !closed) {
      const cmd = (slot.active = slot.queue.shift()!)
      slot.activity = activityBuffer((activity) => report(cmd.commandId, { activity }))
      let outcome: Stage = 'completed'
      try {
        await perform(slot, cmd)
      } catch (e) {
        outcome = 'failed'
        slot.activity.flush()
        if (!slot.stop && !closed) stage(cmd, 'failed', String(e).slice(0, 3000))
      }
      slot.activity.flush()
      slot.activity = undefined
      trees.release(cmd.memberId)
      if (cmd.general || cmd.execution || cmd.observe) await release(slot)
      if (slot.stop) stage(cmd, 'stopped')
      for (const c of slot.steered) stage(c, slot.stop ? 'stopped' : outcome, '随当前轮结束')
      slot.steered = []
      accepted.delete(cmd.commandId)
      slot.active = undefined
    }
  }
  async function halt(slot: Slot) {
    if (slot.active) trees.cancel(slot.active.memberId)
    slot.action?.stop()
    if (slot.active && slot.session) await slot.session.interrupt()
    await slot.running
    await release(slot)
    for (const c of slot.queue) stage(c, 'stopped')
    slot.queue = []
  }
  async function receive(cmd: Command) {
    if (!cfg.enabled || closed) return
    if (!db.prepare("INSERT OR IGNORE INTO commands VALUES(?,'received')").run(cmd.commandId).changes)
      return
    let w: LocalWorkspace
    try {
      w = permission(cmd)
    } catch (e) {
      stage(cmd, 'failed', String(e))
      return
    }
    stage(cmd, 'received', '设备已接收')
    if (cmd.general) mkdirSync(join(root, 'general'), { mode: 0o700, recursive: true })
    const slot: Slot = slots.get(cmd.memberId) ?? {
      work: cmd.general ? join(root, 'general') : w.path,
      queue: [],
      steered: [],
    }
    slots.set(cmd.memberId, slot)
    if (cmd.type === 'run.stop') {
      slot.stop = cmd
      await halt(slot)
      slots.delete(cmd.memberId)
      trees.retire(cmd.memberId)
      db.prepare('DELETE FROM grants WHERE member=?').run(cmd.memberId)
      db.prepare('DELETE FROM bindings WHERE member=?').run(cmd.memberId)
      stage(cmd, 'stopped', '已释放会话')
      return
    }
    if (slot.stop) {
      stage(cmd, 'stopped')
      return
    }
    if (slot.active) {
      if (
        cmd.steer &&
        !cmd.execution &&
        !slot.active.execution &&
        !slot.active.observe &&
        !cmd.observe &&
        !cmd.nativeSkills?.length &&
        !cmd.skills?.length &&
        slot.session?.canSteer &&
        slot.active.revision === cmd.revision
      ) {
        await slot.session.steer(cmd.prompt)
        slot.steered.push(cmd)
        stage(cmd, 'accepted', '已插入当前轮')
        return
      }
      stage(cmd, 'pending', '等待下一轮')
    }
    slot.queue.push(cmd)
    if (!slot.active) slot.running = pump(slot)
  }
  async function revoke(version: number) {
    cancelConsultations()
    cfg.enabled = false
    cfg.version = version
    saveConfig(root, cfg)
    await Promise.all([...slots.values()].map(halt))
    if (ws.readyState === WebSocket.OPEN) write({ type: 'revoked' })
  }
  const post = async (path: string, body: object) =>
    (
      await api(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).json() as Promise<any>
  async function register(r: any) {
    const next = [...cfg.workspaces]
    const item = registerWorkspace(next, r.path, r.project, r.alias)
    const w = await post('/local/register', { ...describe(item), explicit: !!r.project })
    cfg.workspaces = [{ ...w, path: item.path }, ...cfg.workspaces.filter((x) => x.id !== w.id)]
    saveConfig(root, cfg)
    void refreshNative()
    return w
  }
  const notices: { taskId: string; project: string; kind: string; seq: number }[] = []
  async function handle(r: any) {
    if (r.op === 'status')
      return {
        url: cfg.url,
        notices,
        owner: cfg.owner,
        id: cfg.id,
        online: ready,
        passwordless,
        paused: !!cfg.paused,
        agents: runtimes,
        workspaces: cfg.workspaces.map((w) => ({ id: w.id, project: w.project, alias: w.alias })),
        jobs: [...slots.values()].flatMap((slot) =>
          [slot.active, ...slot.queue]
            .filter((c): c is Command => !!c)
            .map((c) => ({
              id: c.memberId,
              taskId: c.taskId,
              agent: c.agent,
              project: c.project,
              waiting: slot.active !== c,
            })),
        ),
      }
    if (r.op === 'trees') return trees.list()
    if (r.op === 'remove-tree') {
      trees.remove(r.id)
      return { removed: true }
    }
    if (r.op === 'pause' || r.op === 'resume') {
      cfg.paused = r.op === 'pause'
      saveConfig(root, cfg)
      if (ready) write({ type: 'pause', paused: cfg.paused })
      return { paused: cfg.paused }
    }
    if (r.op === 'stop') {
      const target = slots.get(r.id)
      const cmd = target?.active
      if (!target || !cmd) throw new Error('任务未在运行')
      target.stop = cmd
      await halt(target)
      slots.delete(r.id)
      db.prepare('DELETE FROM bindings WHERE member=?').run(r.id)
      return { stopped: true }
    }
    if (!ready || !cfg.enabled) throw new Error('设备未连接中心')
    if (r.op === 'login') {
      const { code } = await post('/local/browser-login', {})
      return { url: cfg.url + '/#device-login/' + code }
    }
    if (r.op === 'unshare') {
      const share = db.prepare('SELECT task FROM folders WHERE id=?').get(r.id)
      if (!share) throw new Error('本机不存在此共享')
      return post('/local/unshare', { taskId: share.task, shareId: r.id })
    }
    if (r.op === 'share') return folders.share(r.taskId, r.path)
    if (r.op === 'claim') return post('/local/claim', { id: r.id })
    if (r.op === 'open' || r.op === 'confirm') {
      if (r.op === 'confirm') await post('/local/claim', { id: r.id })
      const w = r.path ? await register(r) : undefined
      if (r.op === 'open') {
        const ticket = await post('/local/open', { workspaceId: w?.id, taskId: r.taskId })
        return { url: cfg.url + '/#open/' + ticket.id, workspace: w }
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          confirmations.delete(r.id)
          reject(new Error('中心未确认关联'))
        }, 15000)
        confirmations.set(r.id, (error) => {
          clearTimeout(timer)
          confirmations.delete(r.id)
          if (error) reject(new Error(error))
          else resolve({ linked: true })
        })
        write({ type: 'local.confirm', id: r.id, workspaceId: w?.id })
      })
    }
    if (r.op === 'unbind') return post('/local/unbind', {})
    throw new Error('未知本机请求')
  }
  const ipc = serveLocal(root, handle)
  const consultations = new Map<string, AbortController>()
  function cancelConsultations() {
    for (const job of consultations.values()) job.abort()
  }
  async function remote(op: string, a: any) {
    if (op === 'consult.stop') {
      consultations.get(a.id)?.abort()
      return { stopped: true }
    }
    if (op === 'consult') {
      if (
        !cfg.enabled ||
        cfg.paused ||
        a.owner !== cfg.owner ||
        a.version !== cfg.version ||
        !cfg.agents.includes(a.agent) ||
        typeof a.prompt !== 'string' ||
        !a.id ||
        consultations.has(a.id)
      )
        throw Error('未授权的独立会话')
      const job = new AbortController()
      consultations.set(a.id, job)
      try {
        return await consult(
          a.agent,
          a.prompt,
          AbortSignal.any([job.signal, AbortSignal.timeout(290000)]),
          a.web === true,
          driver,
        )
      } finally {
        consultations.delete(a.id)
      }
    }
    if (op === 'identity.notes') {
      const w = cfg.workspaces.find((w) => w.id === a.workspaceId && w.project === a.project)
      if (
        !cfg.enabled ||
        a.owner !== cfg.owner ||
        a.version !== cfg.version ||
        a.nodeId !== cfg.id ||
        !w ||
        !cfg.agents.includes(a.agent)
      )
        throw Error('无权访问此智能体的笔记')
      const key = JSON.stringify([cfg.owner, cfg.id, w.project, w.id, a.agent, a.botId])
      if (a.value === undefined)
        return {
          value: db.prepare('SELECT value FROM identity_notes WHERE key=?').get(key)?.value ?? '',
        }
      if (a.value === '') db.prepare('DELETE FROM identity_notes WHERE key=?').run(key)
      else db.prepare('INSERT OR REPLACE INTO identity_notes VALUES(?,?)').run(key, a.value)
      return { value: a.value }
    }
    if (op === 'usage.quota') return { quotas: await readQuota(cfg.agents) }
    if (op === 'skills.refresh') {
      await refreshNative()
      return { count: catalog.size }
    }
    if (op === 'review.snapshot' || op === 'review.inspect' || op === 'review.original') {
      const w = cfg.workspaces.find((w) => w.id === a.workspaceId)
      if (!cfg.enabled || cfg.paused || !w || cfg.owner !== a.owner || cfg.version !== a.version)
        throw Error('未授权评审此目录')
      if (op === 'review.snapshot') return freezeProject(root, w)
      return inspectProject(
        root,
        w.id,
        a.digest,
        a.request,
        op === 'review.original' ? a.original : undefined,
      )
    }
    if (op === 'review.source') {
      const w = cfg.workspaces.find((w) => w.id === a.workspaceId)
      if (!w) throw new Error('工作区不可用')
      return reviewSources(w.path, a)
    }
    if (op === 'group.choose') {
      if (
        cfg.manager !== 'dsh' ||
        !cfg.agents.includes('dsh') ||
        cfg.paused ||
        a.owner !== cfg.owner ||
        a.version !== cfg.version
      )
        throw new Error('未授权群聊大总管')
      return route(a.request)
    }
    if (op === 'team.publish') {
      const shares: TeamShare[] = a.shares
      if (
        cfg.paused ||
        !shares.length ||
        shares.some(
          (x) =>
            x.owner !== cfg.owner ||
            x.nodeId !== cfg.id ||
            x.version !== cfg.version ||
            !['peer', 'work'].includes(x.mode) ||
            !cfg.workspaces.some(
              (w) => w.id === x.workspaceId && w.project === x.localProject && !describe(w).missing,
            ) ||
            !runtimes.some((r) => r.kind === x.agent && !r.blocked),
        )
      )
        throw new Error('请选择本机已登记的目录和可用智能体')
      for (const x of shares)
        db.prepare('INSERT INTO team_shares VALUES(?,?)').run(x.id, JSON.stringify(x))
      return { ok: true }
    }
    if (op === 'grant.issue') {
      if (
        cfg.paused ||
        a.owner !== cfg.owner ||
        a.nodeId !== cfg.id ||
        a.version !== cfg.version ||
        !cfg.workspaces.some((w) => w.id === a.workspaceId) ||
        !cfg.agents.includes(a.agent)
      )
        throw new Error('设备不同意本次派工')
      db.prepare('INSERT INTO grants VALUES(?,?,?)').run(a.id, a.memberId, JSON.stringify(a))
      return { ok: true }
    }
    if (op.startsWith('folder.')) return folders.execute(op, a)
    if (op === 'git.changes' || op === 'git.publish') {
      const w = cfg.workspaces.find((x) => x.id === a.workspaceId)
      if (!w) throw new Error('无效工作区')
      if (op === 'git.changes') return changes(w.path)
      const bytes = makePatch(w.path, a.base, a.paths)
      return putFile(
        api,
        a.taskId,
        { 'x-transfer': a.key },
        {
          name: w.alias + '.patch',
          size: bytes.length,
          sha256: digest(bytes),
          kind: 'patch',
          base: a.base,
        },
        (offset, n) => bytes.subarray(offset, offset + n),
      )
    }
    if (op === 'file.save') {
      const f = await download(api, root, a.taskId, { 'x-transfer': a.key }, a.file)
      return { id: f.id, sha256: f.sha256, name: a.file.name }
    }
    if (op === 'tree.list') return trees.list()
    if (op === 'tree.remove') {
      trees.remove(a.id)
      return { removed: true }
    }
    throw new Error('不支持的设备操作')
  }
  function connect() {
    ready = false
    ws = new WebSocket(cfg.url.replace(/^https:/, 'wss:') + '/ws/node')
    ws.onopen = () =>
      write({
        type: 'hello',
        multiAgent: true,
        identities: true,
        consult: true,
        reviewCapable: true,
        projectReview: true,
        chatPermissions: true,
        chatFiles: true,
        groupRouting: cfg.manager === 'dsh',
        teamShares: db
          .prepare('SELECT id FROM team_shares')
          .all()
          .map((r) => r.id),
        secret: cfg.secret,
        version: cfg.version,
        runtimes,
        manager: cfg.manager,
        actions: cfg.actions?.map(({ id, version, workspaceId }) => ({ id, version, workspaceId })),
        workspaces: workspaces(),
        paused: !!cfg.paused,
        queued: [...slots.values()].flatMap((slot) => slot.queue.map((c) => c.commandId)),
      })
    ws.onmessage = async (e) => {
      if (closed) return
      const msg = JSON.parse(String(e.data))
      if (msg.type === 'task.notice' && cfg.enabled) {
        const { taskId, project, kind, seq } = msg
        notices.push({ taskId, project, kind, seq })
        if (notices.length > 32) notices.shift()
        return
      }
      if (msg.type === 'local.confirmed') {
        confirmations.get(msg.id)?.(msg.error)
        return
      }
      if (msg.type === 'request' && cfg.enabled) {
        const channel = ws
        try {
          const value = await remote(msg.op, msg.args)
          if (channel.readyState === WebSocket.OPEN)
            channel.send(JSON.stringify({ type: 'reply', id: msg.id, value }))
        } catch (e) {
          if (channel.readyState === WebSocket.OPEN)
            channel.send(
              JSON.stringify({
                type: 'reply',
                id: msg.id,
                error: (e as NodeJS.ErrnoException).code
                  ? '本机操作失败 · ' + (e as NodeJS.ErrnoException).code
                  : (e as Error).message,
              }),
            )
        }
        return
      }
      if (msg.type === 'team.revoke') {
        db.prepare('DELETE FROM team_shares WHERE id IN (SELECT value FROM json_each(?))').run(
          JSON.stringify(msg.ids),
        )
        return
      }
      if (msg.type === 'probe') {
        runtimes = discover()
        write({ type: 'runtimes', runtimes, manager: cfg.manager })
        void refreshNative()
      } else if (msg.type === 'ready') {
        if (msg.teamShares)
          db.prepare('DELETE FROM team_shares WHERE id NOT IN (SELECT value FROM json_each(?))').run(
            JSON.stringify(msg.teamShares),
          )
        db.prepare('DELETE FROM folders WHERE id NOT IN (SELECT value FROM json_each(?))').run(
          JSON.stringify(msg.folders),
        )
        passwordless = !!msg.passwordless
        ready = true
        lastInventory = ''
        void resendReviews(root, cfg, api)
        void refreshNative()
        console.log(
          'online',
          cfg.id,
          runtimes.map((r) => r.kind),
        )
        for (const row of db.prepare('SELECT data FROM outbox ORDER BY rowid').all())
          write({ type: 'receipt', receipt: JSON.parse(String(row.data)) })
        for (const slot of slots.values()) {
          slot.queue = slot.queue.filter((c) => {
            if (!msg.stale.includes(c.commandId)) return true
            stage(c, 'failed', '重连后命令已过期')
            return false
          })
          if (!slot.active && slot.queue.length) slot.running = pump(slot)
        }
        lastPong = Date.now()
        heartbeat = setInterval(() => {
          if (Date.now() - lastPong > 30000) ws.close()
          else if (ready) write({ type: 'ping' })
        }, 10000)
      } else if (msg.type === 'pong') lastPong = Date.now()
      else if (msg.type === 'ack') db.prepare('DELETE FROM outbox WHERE id=?').run(msg.id)
      else if (msg.type === 'revoke') await revoke(msg.version)
      else if (msg.type === 'run.start' || msg.type === 'run.stop') {
        const work = receive(msg).catch((e) => stage(msg, 'failed', String(e)))
        receiving.add(work)
        try {
          await work
        } finally {
          receiving.delete(work)
        }
      }
    }
    ws.onerror = (e) => console.error('WSS', (e as ErrorEvent).message)
    ws.onclose = async (e) => {
      cancelConsultations()
      ready = false
      clearInterval(heartbeat)
      if (closed) return
      if (e.code === 4003) return
      if (e.code === 4002 || !cfg.enabled) return
      reconnect = setTimeout(connect, 1200)
    }
  }
  connect()
  async function close() {
    closed = true
    cancelConsultations()
    clearInterval(refreshTimer)
    ipc.close()
    ready = false
    clearInterval(heartbeat)
    clearTimeout(reconnect)
    ws.close()
    // A run.stop owns its slot until its final receipt and binding cleanup are durable.
    await Promise.all([...receiving, ...[...slots.values()].filter((s) => !s.stop).map(halt)])
    db.close()
  }
  return {
    close,
    disconnect: () => ws.close(),
    get ready() {
      return ready
    },
  }
}

export function deviceApi(cfg: Config) {
  return async function api(path: string, init: RequestInit = {}) {
    const res = await fetch(cfg.url + '/api' + path, {
      ...init,
      headers: { ...init.headers, Authorization: 'Bearer ' + cfg.secret },
    })
    if (!res.ok) throw new Error(((await res.json()) as { error: string }).error)
    return res
  }
}
