import { Learning } from './learning.tsx'
import { useEffect, useState } from 'react'
import {
  Archive,
  BookOpen,
  CheckSquare2,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  FolderOpen,
  GitBranch,
  GitCompare,
  MessagesSquare,
  Monitor,
  Plus,
  ScanSearch,
  UserRound,
  UsersRound,
} from 'lucide-react'
import { type Knowledge } from '../../../packages/protocol/index.ts'
import type { ProjectRoom } from '../../../packages/protocol/projects.ts'
import {
  type Home,
  type Navigate,
  type Target,
  targets,
  targetKey,
  targetName,
  names,
} from './catalog.ts'
import { Avatar, api, fileSize, labels, stages } from './ui.tsx'
import { KnowledgePanel } from './knowledge.tsx'
import './projects.css'

type Thread = Home['tasks'][number]
type Project = { scope: string; name: string; key: string; threads: Thread[] }
function projectList(home: Home) {
  const projects = new Map<string, Project>()
  function include(scope: string, name: string) {
    const key = JSON.stringify([scope, name])
    if (!projects.has(key)) projects.set(key, { scope, name, key, threads: [] })
    return projects.get(key)!
  }
  for (const d of home.devices)
    if (d.enabled) for (const w of d.workspaces) include(home.owner, w.project)
  for (const t of home.teams) for (const p of t.projects) include(t.id, p)
  for (const p of home.sharedProjects) include(p.owner, p.project)
  for (const t of home.tasks) {
    if (!t.archivedAt) include(t.teamId ?? t.owner, t.project).threads.push(t)
  }
  return [...projects.values()]
}

type FolderInfo = {
  nodeId: string
  workspaceId: string
  owner: string
  host: string
  alias: string
  base: string
  dirty?: boolean
  status?: string
  agents: Target[]
}
function projectFolders(home: Home, project: Project, teamId: string) {
  const folders: FolderInfo[] = []
  if (!teamId && project.scope !== home.owner) return folders
  const list = targets(home, teamId).filter((t) => t.project === project.name && t.agent !== 'action')
  if (!teamId)
    for (const d of home.devices.filter((d) => d.enabled)) {
      for (const w of d.workspaces.filter((w) => w.project === project.name)) {
        const status = !d.online ? '离线' : d.paused ? '暂停接单' : w.missing ? '目录失效' : undefined
        folders.push({
          owner: home.owner,
          nodeId: d.id,
          host: d.name,
          workspaceId: w.id,
          alias: w.alias,
          base: w.base,
          dirty: w.dirty,
          status,
          agents: [],
        })
      }
    }
  for (const t of list) {
    let folder = folders.find((f) => f.nodeId === t.nodeId && f.workspaceId === t.workspaceId)
    if (!folder) {
      folder = {
        owner: t.owner,
        nodeId: t.nodeId,
        host: t.nodeName,
        workspaceId: t.workspaceId,
        alias: t.alias,
        base: t.base,
        dirty: t.dirty,
        agents: [],
      }
      folders.push(folder)
    }
    folder.agents.push(t)
  }
  return folders
}

function typeOf(t: Thread) {
  return t.isReview ? '评审' : t.discussion ? '讨论' : '任务'
}
function title(t: Thread) {
  return t.title || t.goal
}

function ProjectRooms({
  home,
  project,
  details,
  go,
}: {
  home: Home
  project: Project
  details: Map<string, ProjectRoom>
  go: Navigate
}) {
  const [filter, choose] = useState('全部')
  const rows = project.threads
    .map((t) => {
      const info = details.get(t.id)
      const issue = info?.activity.find((r) => r.stage === 'unknown' || r.stage === 'failed')
      const working = info?.activity.filter((r) => r.stage !== 'failed' && r.stage !== 'unknown') ?? []
      const accept = t.state === 'review' && t.owner === home.owner
      const needs =
        accept || !!t.mentionCount || ((t.state === 'waiting' || !!issue) && t.owner === home.owner)
      const rank =
        (needs ? 8 : 0) +
        (t.pinnedAt ? 4 : 0) +
        (working.length ? 2 : 0) +
        (t.state === 'review' ? 1 : 0)
      const status =
        t.isSkillReview && t.state === 'waiting'
          ? '联审失败'
          : t.awaitingFirstMessage && t.state === 'working'
            ? t.discussion
              ? '待发言'
              : '待启动'
            : accept
              ? '待你验收'
              : issue
                ? '需核对'
                : working.length
                  ? working.some((r) => r.stage === 'accepted')
                    ? '执行中'
                    : '等待执行'
                  : t.discussion && t.state === 'working'
                    ? '讨论中'
                    : labels[t.state]
      const preview = t.isSkillReview ? t.preview : issue?.reason || info?.summary || t.preview
      return { t, needs, rank, status, issue, working, preview }
    })
    .sort((a, b) => b.rank - a.rank || b.t.updated - a.t.updated)
  const filters = ['全部', '待我处理', '任务', '评审', '讨论']
  const todo = rows.filter((x) => x.needs).length
  const visible = rows.filter(
    ({ t, needs }) => filter === '全部' || (filter === '待我处理' && needs) || filter === typeOf(t),
  )
  const archived = home.tasks.filter(
    (t) => t.archivedAt && (t.teamId ?? t.owner) === project.scope && t.project === project.name,
  )
  return (
    <section className="pw-card pw-rooms">
      <header>
        <h2>
          项目动态 <small>{rows.length}</small>
        </h2>
        {!!archived.length && (
          <button
            className="link"
            onClick={() =>
              go('archive', {
                teamId: project.scope === home.owner ? '' : project.scope,
                archiveKey: project.key,
              })
            }
          >
            <Archive />
            已归档 {archived.length}
          </button>
        )}
      </header>
      <div className="pw-tabs">
        {filters.map((f) => (
          <button key={f} aria-pressed={f === filter} onClick={() => choose(f)}>
            {f}
            {f === '待我处理' && <span>{todo}</span>}
          </button>
        ))}
      </div>
      <div className="pw-stack">
        {visible.map(({ t, status, issue, working, preview }) => {
          const Icon = t.isReview ? ScanSearch : t.discussion ? MessagesSquare : CheckSquare2
          return (
            <button className="pw-room" key={t.id} onClick={() => go(t.id)}>
              <span className="pw-type">
                <Icon />
              </span>
              <div>
                <div className="pw-title">
                  <strong title={title(t)}>{title(t)}</strong>
                  {!!t.mentionCount && <b className="mention-count">@{t.mentionCount}</b>}
                  <span className={'pw-status ' + (issue ? 'waiting' : t.state)}>
                    <i />
                    {status}
                  </span>
                </div>
                {preview && preview !== title(t) && <p>{preview.replace(/[*_`#]/g, '')}</p>}
                <small>
                  {t.isSkillReview ? 'Skill 联审' : typeOf(t)} · {t.owner} ·{' '}
                  {new Date(t.updated).toLocaleString('zh-CN', {
                    month: 'numeric',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  })}
                </small>
                {working.map((r, i) => (
                  <small className="pw-job" key={i}>
                    {r.name || names[r.agent]} · {r.host} · {stages[r.stage]}
                  </small>
                ))}
              </div>
            </button>
          )
        })}
        {!visible.length && (
          <p className="pw-empty">
            {filter === '待我处理'
              ? '当前没有待你处理的事项'
              : filter === '全部'
                ? archived.length
                  ? '本项目的会话均已归档。点击右上角「已归档」查看记录和产物。'
                  : '还没有会话。发起对话或新建任务即可开始。'
                : '暂无' + filter}
          </p>
        )}
      </div>
    </section>
  )
}

type Changes = { base: string; tracked: string[]; newFiles: string[] }
function directoryKey(f: FolderInfo) {
  return JSON.stringify([f.nodeId, f.workspaceId, f.base, f.status, f.dirty])
}

function Workspace({
  folder: f,
  home,
  go,
  changes,
  setChanges,
  teamId,
}: {
  folder: FolderInfo
  changes?: Changes
  setChanges: (next: Changes) => void
  home: Home
  go: Navigate
  teamId: string
}) {
  const [picked, pick] = useState('')
  const [error, warn] = useState('')
  const [busy, setBusy] = useState(false)
  async function query() {
    setBusy(true)
    warn('')
    try {
      setChanges(
        await api<Changes>('/projects/changes', { nodeId: f.nodeId, workspaceId: f.workspaceId }),
      )
    } catch (e) {
      warn((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const target = f.agents.find((x) => targetKey(x) === picked && !x.blocked)
  const mode = home.teams
    .find((t) => t.id === teamId)
    ?.targets.find((t) => t.shareId === target?.shareId)?.mode
  const blocked =
    f.status ||
    (!f.agents.length ? '暂无智能体' : f.agents.every((x) => x.blocked) ? f.agents[0].blocked : '')
  const canInspect =
    f.owner === home.owner &&
    home.devices.some(
      (d) =>
        d.id === f.nodeId &&
        d.online &&
        d.enabled &&
        !d.paused &&
        d.workspaces.some((w) => w.id === f.workspaceId && !w.missing && w.base),
    )
  const base = changes?.base ?? f.base
  const dirty = changes ? !!(changes.tracked.length + changes.newFiles.length) : f.dirty
  return (
    <div className="pw-workspace">
      <div className="pw-title">
        <Monitor />
        <strong>{f.host}</strong>
        <span className={'pw-status ' + (!blocked ? 'live' : '')}>
          <i />
          {blocked || '在线'}
        </span>
      </div>
      <small>
        {f.owner} · {f.alias}
      </small>
      <div className="pw-git">
        <GitBranch />
        <code title={base}>{base ? base.slice(0, 9) : '普通目录'}</code>
        {base && <span className={dirty ? 'waiting' : ''}>{dirty ? '未提交' : '干净'}</span>}
        {canInspect && (
          <button disabled={busy} className="link" onClick={query}>
            {busy ? '查询中…' : changes ? '刷新修改' : '查看修改'}
          </button>
        )}
      </div>
      {error && <small className="danger">{error}</small>}
      {changes && (
        <details className="pw-changes" open>
          <summary>
            {changes.tracked.length} 个修改 · {changes.newFiles.length} 个新增
          </summary>
          <div>
            {changes.tracked.map((x) => (
              <small key={x}>修改 · {x}</small>
            ))}
            {changes.newFiles.map((x) => (
              <small key={x}>新增 · {x}</small>
            ))}
          </div>
        </details>
      )}
      <div className="pw-agents">
        {f.agents.map((x) => {
          const id = targetKey(x)
          return (
            <button
              key={id}
              title={x.blocked || targetName(x)}
              aria-pressed={picked === id}
              disabled={!!x.blocked}
              onClick={() => pick(id === picked ? '' : id)}
            >
              <Avatar agent={x.agent} name={x.botName} />
              {targetName(x)}
              {x.blocked && <small>{x.blocked}</small>}
            </button>
          )
        })}
      </div>
      {target && (
        <div className="pw-agent-actions">
          <button onClick={() => go('discuss', { teamId, target })}>
            <MessagesSquare />
            聊天
          </button>
          {mode !== 'peer' ? (
            <button onClick={() => go('new', { teamId, target })}>
              <Plus />
              派工
            </button>
          ) : (
            <small>仅交流</small>
          )}
          {mode !== 'peer' && target.owner === home.owner && target.projectReview && (
            <button onClick={() => go('review', { teamId, target })}>
              <ScanSearch />
              评审此目录
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function Deliveries({
  project,
  details,
  go,
}: {
  project: Project
  details: Map<string, ProjectRoom>
  go: Navigate
}) {
  const files = project.threads.flatMap((t) => details.get(t.id)?.files.map((f) => ({ ...f, t })) ?? [])
  const [all, show] = useState(false)
  return (
    <section className="pw-card">
      <header>
        <h2>
          项目产物 <small>{files.length}</small>
        </h2>
        {files.length > 5 && (
          <button className="link" onClick={() => show(!all)}>
            {all ? '收起' : '全部产物'}
          </button>
        )}
      </header>
      {(all ? files : files.slice(0, 5)).map((f) => (
        <div key={f.t.id + f.id} className="pw-file">
          <span className="pw-type">
            <FileText />
          </span>
          <div>
            <strong>{f.name}</strong>
            <small>
              {{ file: '附件', report: '报告', patch: '补丁' }[f.kind]} · v{f.revision} ·{' '}
              {fileSize(f.size)}
            </small>
            <button className="link" title={title(f.t)} onClick={() => go(f.t.id)}>
              {title(f.t)}
            </button>
          </div>
          <a
            href={'/api/tasks/' + f.t.id + '/files/' + f.id}
            download
            aria-label={'下载 ' + f.name}
            title="下载"
          >
            <Download />
          </a>
        </div>
      ))}
      {!files.length && <p className="pw-empty">补丁、报告和房间附件会出现在这里。</p>}
    </section>
  )
}

function ProjectMemory({ home, project, go }: { home: Home; project: Project; go: Navigate }) {
  const [items, setItems] = useState<Knowledge[]>([])
  const [error, warn] = useState('')
  const [open, edit] = useState(false)
  const { scope, name } = project
  const permitted =
    scope === home.owner ||
    home.teams.some((t) => t.id === scope) ||
    home.sharedProjects.some((p) => p.owner === scope && p.project === name)
  useEffect(() => {
    if (!permitted) return
    let active = true
    api<Knowledge[]>('/knowledge?' + new URLSearchParams({ owner: scope, project: name }))
      .then((data) => {
        if (active) {
          setItems(data.sort((a, b) => b.updated - a.updated))
          warn('')
        }
      })
      .catch((e) => {
        if (active) {
          warn(e.message)
          setItems([])
        }
      })
    return () => {
      active = false
    }
  }, [home, scope, name, permitted])
  if (!permitted) return null
  return (
    <section className="pw-card">
      <header>
        <h2>
          项目记忆 <small>{items.length}</small>
        </h2>
        <button className="link" onClick={() => edit(true)}>
          <BookOpen />
          管理记忆
        </button>
      </header>
      {error && <small className="danger">{error}</small>}
      {items.slice(0, 5).map((n) => (
        <details key={n.version} className="pw-note">
          <summary>
            <span>{n.label}</span>
            <small>{n.workspaceId ? '目录' : '项目'}</small>
          </summary>
          <p>{n.value}</p>
          <small>
            {n.author} · {new Date(n.updated).toLocaleDateString('zh-CN')}
          </small>
          {project.threads.some((t) => t.id === n.source) && (
            <button className="link" onClick={() => go(n.source)}>
              来源会话
              <ChevronRight />
            </button>
          )}
        </details>
      ))}
      {!items.length && !error && <p className="pw-empty">把共同约定或目录说明保存到这里。</p>}
      {open && (
        <KnowledgePanel home={home} initial={name} sharedOwner={scope} close={() => edit(false)} />
      )}
    </section>
  )
}

export function Projects({ home, go }: { home: Home; go: Navigate }) {
  const projects = projectList(home)
  const [changes, update] = useState<Record<string, Changes>>({})
  const [selected, select] = useState(() => sessionStorage.getItem('project:' + home.owner))
  const [details, setDetails] = useState(new Map<string, ProjectRoom>())
  const [error, warn] = useState('')
  useEffect(() => {
    let active = true
    api<ProjectRoom[]>('/projects')
      .then((data) => {
        if (active) {
          setDetails(new Map(data.map((t) => [t.id, t])))
          warn('')
        }
      })
      .catch((e) => {
        if (active) {
          setDetails(new Map())
          warn(e.message)
        }
      })
    return () => {
      active = false
    }
  }, [home])
  const project = projects.find((p) => p.key === selected) ?? projects[0]
  if (!project)
    return (
      <main className="project-board">
        <div className="pw-blank">
          <FolderOpen />
          <h1>准备你的第一个项目</h1>
          <p>
            在项目目录运行 <code>collab .</code> 登记工作区，也可以加入团队使用共享项目。
          </p>
          <button onClick={() => go('devices')}>管理设备</button>
          <button className="primary" onClick={() => go('teams')}>
            扁平团队
          </button>
        </div>
      </main>
    )
  function scopeName(scope: string) {
    if (scope === home.owner) return '个人项目'
    const team = home.teams.find((t) => t.id === scope)
    return team ? '团队 · ' + team.name + ' / ' + team.creator : scope + ' 分享'
  }
  const teamId = home.teams.find((t) => t.id === project.scope)?.id ?? ''
  const folders = projectFolders(home, project, teamId)
  const agents = folders.flatMap((f) => f.agents.filter((x) => !x.blocked))
  const workers = targets(home, teamId, true).filter(
    (x) => !x.blocked && x.project === project.name && x.agent !== 'action',
  )
  const hosts = new Set(folders.map((x) => x.nodeId))
  const bases = new Set(folders.map((f) => changes[directoryKey(f)]?.base ?? f.base).filter(Boolean))
  const preset = { teamId, project: project.name }
  const shared = !teamId && home.owner !== project.scope
  return (
    <main className="project-board">
      <div className="pw-inner">
        <header className="pw-top">
          <div className="pw-current">
            <span className="pw-icon">
              {teamId ? <UsersRound /> : shared ? <UserRound /> : <FolderOpen />}
            </span>
            <div>
              <small>
                {scopeName(project.scope)} · {hosts.size} 台主机 · {agents.length} 位可用 AI
              </small>
              <div className="pw-select">
                <h1>{project.name}</h1>
                <ChevronDown />
                <select
                  aria-label="切换项目"
                  value={project.key}
                  onChange={(e) => {
                    select(e.target.value)
                    update({})
                    sessionStorage.setItem('project:' + home.owner, e.target.value)
                  }}
                >
                  {projects.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.name} · {scopeName(p.scope)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
          {!shared && (
            <div className="pw-actions">
              <button disabled={!agents.length} onClick={() => go('discuss', preset)}>
                <MessagesSquare />
                新对话
              </button>
              <button
                disabled={!workers.some((x) => x.reviewCapable)}
                onClick={() => go('review', preset)}
              >
                <ScanSearch />
                交叉评审
              </button>
              <button disabled={!workers.length} className="primary" onClick={() => go('new', preset)}>
                <Plus />
                新建任务
              </button>
            </div>
          )}
        </header>
        {error && <p role="alert">{error}</p>}
        <div className="pw-grid" key={project.key}>
          <div className="pw-col">
            <ProjectRooms home={home} project={project} details={details} go={go} />
            <Deliveries project={project} details={details} go={go} />
          </div>
          <div className="pw-col">
            <section className="pw-card pw-resources">
              <header>
                <h2>
                  工作区与智能体 <small>{folders.length}</small>
                </h2>
                {!shared && (
                  <button className="link" onClick={() => go(teamId ? 'teams' : 'agents', { teamId })}>
                    管理
                    <ChevronRight />
                  </button>
                )}
              </header>
              {bases.size > 1 && (
                <p className="pw-diverge">
                  <GitCompare />
                  各工作区的 Git 基线不同，合并前请核对提交。
                </p>
              )}
              {!!agents.length && <p className="pw-hint">点击智能体可直接聊天或派工。</p>}
              {folders.map((f) => (
                <Workspace
                  key={directoryKey(f)}
                  changes={changes[directoryKey(f)]}
                  setChanges={(next) => update((old) => ({ ...old, [directoryKey(f)]: next }))}
                  folder={f}
                  home={home}
                  go={go}
                  teamId={teamId}
                />
              ))}
              {!folders.length && (
                <p className="pw-empty">
                  {shared
                    ? '可通过已分享的会话与对方协作。'
                    : teamId
                      ? '还没有成员共享此项目的智能体。'
                      : '尚未登记工作区。'}
                </p>
              )}
            </section>
            <ProjectMemory home={home} project={project} go={go} />
            <Learning home={home} project={project.name} scope={project.scope} />
          </div>
        </div>
      </div>
    </main>
  )
}
