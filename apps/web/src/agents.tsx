import { useState } from 'react'
import {
  Plus,
  MessageSquare,
  PenLine,
  Trash2,
  Monitor,
  FolderOpen,
  ShieldCheck,
  ScanSearch,
  ArrowUpRight,
  ContactRound,
  X,
  Check,
  UsersRound,
} from 'lucide-react'
import type { Bot } from '../../../packages/protocol/index.ts'
import {
  names,
  type Home,
  type Navigate,
  type Target,
  targets,
  targetName,
  targetKey,
  type Run,
} from './catalog.ts'
import { IdentityCard } from './identity.tsx'
import { api, Avatar } from './ui.tsx'

const templates = [
  ['开发', '拆解需求、实现代码，提交变更说明和验证记录。'],
  ['评审', '从正确性、边界条件和可维护性检查实现，列出具体问题与修改建议。'],
  ['测试', '设计测试用例，独立验证结果，报告复现步骤和遗漏的边界。'],
]
export function Agents({ home, go, run, busy }: { home: Home; go: Navigate; run: Run; busy: boolean }) {
  const [identity, inspect] = useState<Target>()
  const [editing, edit] = useState<Bot | null>()
  const [filter, setFilter] = useState('')
  const available = targets(home).filter((x) => x.agent !== 'action')
  const folders = available.filter(
    (x) => !x.botId && (x.canFork || home.devices.some((d) => d.id === x.nodeId && d.identities)),
  )
  const devices = home.devices.filter((x) => x.enabled)
  const workspaces = devices.flatMap((device) =>
    device.workspaces.map((workspace) => ({ device, workspace })),
  )
  const projects = [...new Set(workspaces.map(({ workspace }) => workspace.project))]
  const selected = projects.includes(filter) ? filter : ''
  function actions(x: Target) {
    return (
      <div className="agent-actions">
        <button className="link" onClick={() => inspect(x)} aria-label={targetName(x) + ' 的档案'}>
          档案
        </button>
        <button disabled={!!x.blocked} onClick={() => go('discuss', { teamId: '', target: x })}>
          <MessageSquare />
          聊天
        </button>
        <button
          disabled={!!x.blocked}
          className="link"
          onClick={() => go('new', { teamId: '', target: x })}
        >
          派工 <ArrowUpRight />
        </button>
      </div>
    )
  }
  return (
    <main className="agents-view">
      <div className="agents-content">
        <header>
          <div>
            <h1>我的智能体</h1>
            <p>同一台电脑的 AI 可以分设多个固定角色，分别保留职责、会话和笔记。</p>
          </div>
          <button className="primary" onClick={() => edit(null)}>
            <Plus />
            新建固定角色
          </button>
        </header>
        <section className={'chat-default' + (home.defaultExecution ? ' elevated' : '')}>
          <ShieldCheck />
          <div>
            <strong>默认执行权限</strong>
            <small>我的全部电脑与项目 · 已有和新建的群聊、单聊</small>
            <p>
              {home.defaultExecution
                ? '你发起时，自己的 AI 可执行命令、启动应用和修改文件。单独撤销的成员仍只讨论。'
                : '群聊默认只讨论，仍可给指定 AI 单独授权。'}
            </p>
          </div>
          <div className="default-modes" role="group" aria-label="我的默认执行权限">
            {[false, true].map((enabled) => (
              <button
                key={String(enabled)}
                type="button"
                aria-pressed={!!home.defaultExecution === enabled}
                disabled={busy}
                onClick={() => {
                  if (!!home.defaultExecution === enabled) return
                  void run(async () => {
                    await api('/chat-default', { enabled })
                  })
                }}
              >
                {enabled ? '最高权限' : '纯讨论'}
              </button>
            ))}
          </div>
        </section>
        <div className="agent-line">
          <h2>
            固定角色 <small>{home.bots.length}</small>
          </h2>
          <button className="link" onClick={() => go('teams')}>
            <UsersRound />
            共享到团队
          </button>
        </div>
        <div className="agent-cards">
          {home.bots.map((bot) => {
            const x = available.find((x) => x.botId === bot.id)
            const d = devices.find((d) => d.id === bot.nodeId)
            const w = d?.workspaces.find((w) => w.id === bot.workspaceId)
            return (
              <section key={bot.id}>
                <header>
                  <Avatar agent={bot.agent} name={bot.name} />
                  <div>
                    <h3>{bot.name}</h3>
                    <small>
                      {names[bot.agent]} · {d?.name ?? '设备已撤销'} / {w?.alias}
                    </small>
                  </div>
                  <button className="plain" aria-label={'编辑 ' + bot.name} onClick={() => edit(bot)}>
                    <PenLine />
                  </button>
                  <button
                    className="plain"
                    disabled={busy}
                    aria-label={'删除 ' + bot.name}
                    onClick={() => {
                      if (confirm('删除角色「' + bot.name + '」？已有对话会保留。'))
                        void run(async () => {
                          await api('/bots', { id: bot.id, remove: true })
                        })
                    }}
                  >
                    <Trash2 />
                  </button>
                </header>
                <p>{bot.duty}</p>
                {x ? (
                  actions(x)
                ) : d && w && d.runtimes.some((r) => r.kind === bot.agent) ? (
                  actions({
                    ...bot,
                    nodeName: d.name,
                    alias: w.alias,
                    owner: home.owner,
                    project: w.project,
                    base: w.base,
                    botId: bot.id,
                    botName: bot.name,
                    blocked: '当前不可用',
                  })
                ) : (
                  <small>当前不可用</small>
                )}
              </section>
            )
          })}
        </div>
        {!home.bots.length && (
          <button className="empty-role" onClick={() => edit(null)}>
            <span>
              <ContactRound />
            </span>
            <div>
              <b>创建你的第一位 AI 搭档</b>
              <small>从开发、评审、测试开始，也可以自己写职责。</small>
            </div>
            <Plus />
          </button>
        )}
        <div className="agent-line">
          <h2>
            按项目分配 <small>{projects.length} 个项目</small>
          </h2>
          <button className="link" onClick={() => go('devices')}>
            <Monitor />
            管理设备
          </button>
        </div>
        {projects.length > 0 && (
          <select value={selected} aria-label="按项目筛选" onChange={(e) => setFilter(e.target.value)}>
            <option value="">全部项目</option>
            {projects.map((project) => (
              <option key={project}>{project}</option>
            ))}
          </select>
        )}
        {projects
          .filter((p) => !selected || p === selected)
          .map((project) => {
            const group = workspaces.filter(({ workspace }) => workspace.project === project)
            const hosts = new Set(group.map(({ device }) => device.id))
            return (
              <section key={project} className="agent-group" aria-label={project}>
                <header>
                  <FolderOpen />
                  <h3>{project}</h3>
                  <small>{hosts.size} 台主机</small>
                </header>
                {group.map(({ device: d, workspace: w }) => {
                  const blocked = !d.online
                    ? '离线'
                    : d.paused
                      ? '暂停接单'
                      : w.missing
                        ? '目录失效'
                        : ''
                  const list = blocked
                    ? d.runtimes.map((r) => ({
                        nodeId: d.id,
                        workspaceId: w.id,
                        nodeName: d.name,
                        alias: w.alias,
                        owner: home.owner,
                        project: w.project,
                        base: w.base,
                        agent: r.kind,
                        blocked,
                      }))
                    : available.filter((x) => x.nodeId === d.id && x.workspaceId === w.id && !x.botId)
                  return (
                    <div key={d.id + '/' + w.id} className="project-host">
                      <div className="project-host-title">
                        <Monitor />
                        <b>
                          {d.name}
                          {w.alias !== project ? ' / ' + w.alias : ''}
                        </b>
                        <small className={blocked ? '' : 'team-online'}>{blocked || '在线'}</small>
                        {!blocked && d.projectReview && list.length > 0 && (
                          <button
                            className="link"
                            onClick={() => go('review', { teamId: '', target: list[0] })}
                          >
                            <ScanSearch />
                            评审项目
                          </button>
                        )}
                      </div>
                      {list.map((x) => (
                        <div className="agent-line" key={targetKey(x)}>
                          <Avatar agent={x.agent} />
                          <div className="agent-folder">
                            <b>{targetName(x)}</b>
                            {x.blocked && <small>{x.blocked}</small>}
                          </div>
                          {actions(x)}
                        </div>
                      ))}
                      {!blocked && !list.length && <p>这台主机没有可用的智能体。</p>}
                    </div>
                  )
                })}
              </section>
            )
          })}
        {devices
          .filter((d) => !d.workspaces.length && !selected)
          .map((d) => (
            <p key={d.id}>
              {d.name} 暂无项目。在项目目录运行 <code>collab .</code> 即可登记。
            </p>
          ))}
        {!devices.length && <a href="#install">安装桌面助手并绑定电脑</a>}
        {identity && (
          <IdentityCard target={identity} home={home} go={go} close={() => inspect(undefined)} />
        )}
        {editing !== undefined && (
          <RoleEditor {...{ folders }} bot={editing} close={() => edit(undefined)} />
        )}
      </div>
    </main>
  )
}
function RoleEditor({ bot, close, folders }: { bot: Bot | null; close: () => void; folders: Target[] }) {
  const [busy, lock] = useState(false)
  const [name, setName] = useState(bot?.name ?? '')
  const [key, setKey] = useState('')
  const [duty, describe] = useState(bot?.duty ?? '')
  const [error, show] = useState('')
  const folder = bot
    ? folders.find(
        (x) => x.agent === bot.agent && x.nodeId === bot.nodeId && x.workspaceId === bot.workspaceId,
      )
    : key
      ? folders.find((x) => targetKey(x) === key)
      : folders[0]
  return (
    <div className="modal">
      <div className="bot-modal" role="dialog" aria-label="固定角色">
        <header>
          <h2>{bot ? '编辑固定角色' : '新建固定角色'}</h2>
          <button className="plain" onClick={close} aria-label="关闭">
            <X />
          </button>
        </header>
        {folder ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              lock(true)
              try {
                await api('/bots', {
                  id: bot?.id,
                  name,
                  duty,
                  nodeId: folder.nodeId,
                  agent: folder.agent,
                  workspaceId: folder.workspaceId,
                })
                close()
              } catch (err) {
                show((err as Error).message)
              } finally {
                lock(false)
              }
            }}
          >
            <label>
              AI、电脑和目录
              <select
                disabled={!!bot}
                value={targetKey(folder)}
                onChange={(e) => setKey(e.target.value)}
              >
                {folders.map((x) => (
                  <option key={targetKey(x)} value={targetKey(x)}>
                    {names[x.agent]} · {x.nodeName} · {x.project} / {x.alias}
                  </option>
                ))}
              </select>
            </label>
            <div className="role-presets">
              {templates.map(([n, d]) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={name === n}
                  onClick={() => {
                    setName(n)
                    describe(d)
                  }}
                >
                  {n}
                </button>
              ))}
            </div>
            <label>
              角色名称
              <input
                required
                maxLength={32}
                value={name}
                placeholder="例如，API 评审"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              角色职责
              <textarea
                required
                rows={4}
                maxLength={1200}
                value={duty}
                onChange={(e) => describe(e.target.value)}
                placeholder="它擅长什么？希望它怎样汇报？"
              />
            </label>
            <small>
              固定角色保留设定。每个新房间开启独立会话，共享后团队可看到名称和职责。修改对新会话生效。
            </small>
            {error && <p role="alert">{error}</p>}
            <button className="primary" disabled={busy || !name.trim() || !duty.trim()}>
              <Check />
              保存角色
            </button>
          </form>
        ) : (
          <p>
            请先在已更新的电脑登记 AI 工作区。<a href="#install">查看助手安装指南</a>
          </p>
        )}
      </div>
    </div>
  )
}
