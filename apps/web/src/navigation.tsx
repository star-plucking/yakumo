import { useState } from 'react'
import {
  Search,
  FlaskConical,
  BookOpenCheck,
  Archive,
  ArchiveRestore,
  PanelsTopLeft,
  Folders,
  ChevronDown,
  ScanSearch,
  Blocks,
  Plus,
  SquarePen,
  UsersRound,
  MessagesSquare,
  Network,
  Bot,
  Monitor,
  CheckSquare2,
  BookOpen,
  LogOut,
  Menu,
  PanelRight,
  Pin,
} from 'lucide-react'
import { type Room } from '../../../packages/protocol/index.ts'
import { type Home, type Navigate, type ArchiveThread, managerOf, names } from './catalog.ts'
import { Avatar, Status } from './ui.tsx'
import { AboutBrand } from './brand.tsx'
import { Activity } from './activity.tsx'
import { Notifications } from './notifications.tsx'
import { ThreadSettings } from './threads.tsx'
import { JoinPerson } from './people.tsx'
type Shared = {
  archive: ArchiveThread
  busy: boolean
  id: string
  home: Home
  notes: () => void
  devices: () => void
}
function when(time: number) {
  if (!time) return ''
  const d = new Date(time)
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : d.getMonth() + 1 + '/' + d.getDate()
}
export function Sidebar({
  home,
  id,
  archive,
  busy,
  go,
  notes,
  devices,
  logout,
  menu,
}: { go: Navigate; logout: () => void; menu: boolean } & Shared) {
  const [query, search] = useState('')
  const groupKey = 'sc-group-' + home.owner
  const [grouped, groupBy] = useState(() => localStorage.getItem(groupKey) === '1')
  const [folded, fold] = useState<string[]>([])
  const [filter, show] = useState('全部')
  const online = home.devices.filter((d) => d.online).length
  const saved = home.tasks.filter((t) => t.archivedAt)
  const tagged = saved.reduce((n, t) => n + t.mentionCount, 0)
  const threads = home.tasks.filter(
    (t) =>
      !t.archivedAt &&
      [t.title, t.goal, t.preview, t.project, t.owner, ...t.participants]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()) &&
      (filter === '全部' ||
        (filter === '评审' && t.isReview) ||
        (filter === '任务' && !t.discussion && !t.isReview) ||
        (filter === '聊天' && t.discussion) ||
        (filter === '待验收' && t.state === 'review')),
  )
  const sections = new Map<string, { label: string; items: typeof threads }>()
  for (const t of [...threads].sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0))) {
    const key = t.pinnedAt
      ? 'pinned'
      : grouped
        ? JSON.stringify([t.teamId ?? t.owner, t.project])
        : 'recent'
    const area =
      home.teams.find((g) => g.id === t.teamId)?.name ?? (t.owner === home.owner ? '个人' : t.owner)
    const label = t.pinnedAt ? '已置顶' : grouped ? t.project + ' · ' + area : '最近会话'
    if (!sections.has(key)) sections.set(key, { label, items: [] })
    sections.get(key)!.items.push(t)
  }
  return (
    <nav aria-label="工作区导航" className={menu ? 'expanded' : ''}>
      <div className="sc-brand-row">
        <AboutBrand />
        <Notifications home={home} go={go} />
      </div>
      <div className="start-buttons">
        <button className="primary" onClick={() => go('discuss')}>
          <SquarePen />
          新对话
        </button>
        <button onClick={() => go('new')}>
          <Plus />
          新建任务
        </button>
      </div>
      <button
        className={'workspace-link' + (id === 'projects' ? ' selected' : '')}
        onClick={() => go('projects')}
      >
        <PanelsTopLeft />
        项目工作台<small>v0.7.1</small>
      </button>
      <button
        className={'review-link' + (id === 'review' || id.startsWith('review/') ? ' selected' : '')}
        onClick={() => go('review')}
      >
        <ScanSearch />
        交叉评审 <small>Reviewer</small>
      </button>
      <button
        className={'chief-link' + (id === 'general' ? ' selected' : '')}
        onClick={() => go('general')}
      >
        <Avatar manager />
        <span>
          <strong>大主管</strong>
          <small>{managerOf(home)?.online ? '在线 · 总聊' : '总聊 · 未连接'}</small>
        </span>
        <Pin />
      </button>
      <div className="find-room">
        <Search />
        <input
          type="search"
          placeholder="搜索会话或成员"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <button
          className="plain group-toggle"
          title="按项目分组"
          aria-label="按项目分组"
          aria-pressed={grouped}
          onClick={() => {
            groupBy(!grouped)
            localStorage.setItem(groupKey, grouped ? '0' : '1')
            fold([])
          }}
        >
          <Folders />
        </button>
      </div>
      <div className="thread-filters">
        {['全部', '聊天', '任务', '评审', '待验收'].map((x) => (
          <button key={x} aria-pressed={filter === x} onClick={() => show(x)}>
            {x}
          </button>
        ))}
      </div>
      <div className="thread-list" aria-label="最近会话">
        {[...sections].map(([group, { label, items }]) => {
          const collapsed = !query && folded.includes(group)
          return (
            <div key={group} className="thread-section">
              {(grouped || sections.has('pinned')) && (
                <button
                  className="plain thread-group-title"
                  title={label}
                  aria-expanded={!collapsed}
                  onClick={() =>
                    fold((f) => (f.includes(group) ? f.filter((x) => x !== group) : [...f, group]))
                  }
                >
                  {group === 'pinned' ? <Pin /> : <ChevronDown />}
                  <strong>{label}</strong>
                  <small>{items.length}</small>
                </button>
              )}
              {!collapsed &&
                items.map((t) => (
                  <div className="thread-item" key={t.id}>
                    <button
                      className={'thread-row' + (id === t.id ? ' selected' : '')}
                      onClick={() => go(t.id)}
                    >
                      <span className={'thread-glyph ' + (t.discussion ? 'group' : t.state)}>
                        {t.isReview ? (
                          <ScanSearch />
                        ) : t.discussion ? (
                          t.participants.length > 1 ? (
                            <UsersRound />
                          ) : (
                            <MessagesSquare />
                          )
                        ) : (
                          <CheckSquare2 />
                        )}
                      </span>
                      <span className="thread-text">
                        <span>
                          <b title={t.title ?? t.goal}>{t.title ?? t.goal}</b>
                          {t.mentionCount > 0 ? (
                            <span
                              className="mention-count"
                              aria-label={'有 ' + t.mentionCount + ' 条消息提到了你'}
                            >
                              @{t.mentionCount}
                            </span>
                          ) : (
                            <time>{when(t.updated)}</time>
                          )}
                        </span>
                        <span>
                          <small>
                            {t.isSkillReview ? 'Skill · ' : ''}
                            {t.project} ·{' '}
                            {t.awaitingFirstMessage && t.state === 'working'
                              ? t.discussion
                                ? '等待第一条消息'
                                : '待启动'
                              : t.preview === t.goal
                                ? t.participants
                                    .map((name) => names[name as keyof typeof names] || name)
                                    .join('、')
                                : t.preview.replace(/[*_`#]/g, '') || t.owner}
                          </small>
                          {t.state === 'review' && <i />}
                        </span>
                      </span>
                    </button>
                    <ThreadSettings item={t} archive={archive} busy={busy} />
                  </div>
                ))}
            </div>
          )
        })}
        {!threads.length && (
          <p>
            {home.tasks.length > saved.length
              ? '暂无匹配的会话'
              : saved.length
                ? '最近列表已清空'
                : '新对话会出现在这里'}
          </p>
        )}
      </div>
      <div className="explore">
        <button className={id === 'research' ? 'selected' : ''} onClick={() => go('research')}>
          <BookOpenCheck />
          多方调研
        </button>
        <button className={id === 'evolution' ? 'selected' : ''} onClick={() => go('evolution')}>
          <FlaskConical />
          进化中心
        </button>
        <button
          aria-label="已归档"
          className={id === 'archive' ? 'archive-link selected' : 'archive-link'}
          onClick={() => go('archive')}
        >
          <Archive />
          已归档
          {tagged > 0 && (
            <span className="mention-count" aria-label={'归档中有 ' + tagged + ' 条提及'}>
              @{tagged}
            </span>
          )}
          <small>{saved.length}</small>
        </button>
        <button className={id === 'agents' ? 'selected' : ''} onClick={() => go('agents')}>
          <Bot />
          我的智能体
        </button>
        <button className={id === 'teams' ? 'selected' : ''} onClick={() => go('teams')}>
          <Network />
          扁平团队
        </button>
        <button className={id === 'skills' ? 'selected' : ''} onClick={() => go('skills')}>
          <Blocks />
          技能库
        </button>
        <button onClick={notes}>
          <BookOpen />
          项目记忆
        </button>
        <button onClick={devices}>
          <Monitor />
          我的设备<small>{online} 台在线</small>
        </button>
      </div>
      <div className="account">
        <Avatar person={home.owner} />
        <b>{home.owner}</b>
        <JoinPerson join={go} home={home} />
        <button className="plain" title="退出登录" aria-label="退出登录" onClick={logout}>
          <LogOut />
        </button>
      </div>
    </nav>
  )
}
export function ConversationBar({
  home,
  id,
  archive,
  busy,
  notes,
  devices,
  room,
  menu,
  connected,
  details,
  toggle,
}: {
  room?: Room
  menu: () => void
  connected: boolean
  details: boolean
  toggle: () => void
} & Shared) {
  const t = room?.task
  const thread = home.tasks.find((x) => x.id === t?.id)
  const archived = !!thread?.archivedAt
  const meta = t?.general ? managerOf(home) : undefined
  const label = t?.general
    ? '大主管'
    : (thread?.title ??
      t?.goal ??
      {
        projects: '项目工作台',
        research: '多方调研',
        evolution: '进化中心',
        archive: '已归档',
        review: '交叉评审',
        skills: '技能库',
        new: '新建任务',
        discuss: '新对话',
        teams: '扁平团队',
        agents: '我的智能体',
      }[id] ??
      (id.startsWith('review/') ? '交叉评审' : id.startsWith('pair/') ? '绑定执行机' : '连接中'))
  const scope = home.teams.find((x) => x.id === t?.teamId)
  return (
    <header className="conversation-bar">
      <button className="plain menu" aria-label="菜单" onClick={menu}>
        <Menu />
      </button>
      {t && (
        <div className="room-symbol">
          {t.general ? (
            <Avatar manager />
          ) : t.review || t.skillReview ? (
            <ScanSearch />
          ) : t.discussion ? (
            <UsersRound />
          ) : (
            <CheckSquare2 />
          )}
        </div>
      )}
      <div className="thread-heading">
        <div>
          <b title={label}>{label}</b>
          {t &&
            !t.general &&
            (t.awaitingFirstMessage && t.state === 'working' ? (
              <small>{t.discussion ? '待发言' : '待启动'}</small>
            ) : (
              <Status state={t.state} />
            ))}
        </div>
        {t && (
          <small>
            {t.general
              ? meta?.manager
                ? names[meta.manager] + ' · ' + meta.name
                : '尚未绑定主管'
              : [
                  archived ? '已归档' : undefined,
                  scope ? scope.name + ' · 团队可见' : undefined,
                  t.project,
                  t.skillReview
                    ? 'Skill 联审 · 仅自己可见'
                    : (t.review ? '交叉评审' : t.discussion ? '聊天' : '任务') +
                      ' · ' +
                      t.members.filter((m) => m.binding !== 'retired').length +
                      ' 位智能体',
                ]
                  .filter(Boolean)
                  .join(' / ')}
          </small>
        )}
      </div>
      <div className="bar-controls">
        {t?.origin && (
          <a className="source-message" href={'#' + t.origin.taskId} title={'原消息 #' + t.origin.seq}>
            来源消息
          </a>
        )}
        {room && !room.task.skillReview && (!t?.discussion || room.runs.length > 0) && (
          <Activity room={room} home={home} />
        )}
        {home.local && (
          <button className="plain local-name" onClick={devices}>
            <Monitor />
            本机 · {home.devices.find((d) => d.id === home.local?.nodeId)?.name}
          </button>
        )}
        <small className={'link-state ' + (connected ? 'live' : '')}>
          <i />
          {connected ? '已连接' : '重连中'}
        </small>
        {t && !t.general && (
          <button
            className={'plain bar-archive' + (archived ? ' saved' : '')}
            disabled={busy}
            title={archived ? '恢复到最近会话' : '归档当前会话'}
            aria-label={archived ? '恢复当前会话' : '归档当前会话'}
            onClick={() => archive(t.id, !archived)}
          >
            {archived ? <ArchiveRestore /> : <Archive />}
            <span>{archived ? '恢复' : '归档'}</span>
          </button>
        )}
        {room?.projectAccess && !room.task.general && (
          <button className="plain" title="项目记忆" aria-label="打开项目记忆" onClick={notes}>
            <BookOpen />
          </button>
        )}
        {room && !room.task.review && !room.task.skillReview && (
          <button
            className={'plain' + (details ? ' open-panel' : '')}
            title={t?.general ? '主管记忆' : '成员与详情'}
            aria-label={t?.general ? '主管记忆' : t?.discussion ? '群聊详情' : '任务详情'}
            aria-expanded={details}
            onClick={toggle}
          >
            <PanelRight />
          </button>
        )}
      </div>
    </header>
  )
}
