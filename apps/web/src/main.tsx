import { SkillReviewRoom } from './skill-review.tsx'
import { Evolution, ResearchPage } from './coordination.tsx'
import { Projects } from './projects.tsx'
import { ArchivePage } from './archive.tsx'
import { SkillLibrary } from './skills.tsx'
import { ReviewStart } from './review-start.tsx'
import { ReviewRoom } from './review-room.tsx'
import { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { X } from 'lucide-react'
import type { Room } from '../../../packages/protocol/index.ts'
import { InstallGuide, Login } from './access.tsx'
import { api } from './ui.tsx'
import type { Home, Selection, Draft } from './catalog.ts'
import { Teams, JoinTeam } from './teams.tsx'
import { ConversationBar, Sidebar } from './navigation.tsx'
import { Pair } from './desktop.tsx'
import { Devices } from './devices.tsx'
import { Discussion, NewTask } from './start.tsx'
import { RoomView } from './room.tsx'
import { KnowledgePanel } from './knowledge.tsx'
import { Agents } from './agents.tsx'
import './style.css'
import './chat.css'
import './review.css'
import './access-controls.css'
import './archive.css'
import './v5.css'
import './brand.css'
function App() {
  const drafts = useRef(new Map<string, Draft>())
  const [home, setHome] = useState<Home>()
  const [auth, login] = useState(true)
  const [room, setRoom] = useState<Room>()
  const [id, select] = useState(location.hash.slice(1))
  const [preset, setPreset] = useState<Selection>()
  const [connected, connect] = useState(false)
  const [menu, toggleMenu] = useState(false)
  const [panel, setPanel] = useState(innerWidth > 1100)
  const [chatPanel, setChatPanel] = useState(false)
  const chat = room?.task.discussion
  const details = chat ? chatPanel : panel
  const toggleDetails = chat ? setChatPanel : setPanel
  const [devices, showDevices] = useState(false)
  const [draft, setDraft] = useState(0)
  const [notes, showNotes] = useState<string>()
  const [error, alert] = useState('')
  const [busy, lock] = useState(false)
  const [notice, showArchive] = useState<{ id: string; archived: boolean; owner: string }>()
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => showArchive(undefined), 5000)
    return () => clearTimeout(timer)
  }, [notice])
  function go(value: string, initial?: Selection) {
    setPreset(initial)
    location.hash = value
    select(value)
    toggleMenu(false)
    if (innerWidth <= 1100) toggleDetails(false)
    alert('')
  }
  useEffect(() => {
    const small = matchMedia('(max-width:1100px)')
    const resize = () => {
      if (small.matches) {
        setPanel(false)
        setChatPanel(false)
      }
    }
    small.addEventListener('change', resize)
    const sync = () => {
      select(location.hash.slice(1))
      toggleMenu(false)
      resize()
    }
    addEventListener('hashchange', sync)
    return () => {
      removeEventListener('hashchange', sync)
      small.removeEventListener('change', resize)
    }
  }, [])
  useEffect(() => {
    if (id.startsWith('device-login/')) {
      history.replaceState(null, '', '#teams')
      void api('/device-login', { code: id.slice('device-login/'.length) })
        .then(() => {
          setHome(undefined)
          login(true)
          go('teams')
        })
        .catch((e) => {
          login(false)
          select('teams')
          alert(e.message)
        })
      return
    }
    if (!auth) drafts.current.clear()
    if (!auth || id === 'install' || id.startsWith('join-team/')) return
    let ws: WebSocket,
      timeout: number,
      ended = false,
      running = false,
      dirty = false
    let current: Room | undefined
    setRoom(undefined)
    async function refresh() {
      if (running) {
        dirty = true
        return
      }
      running = true
      try {
        const data = await api<Home>('/home')
        if (ended) return
        setHome(data)
        if (id.startsWith('open/')) {
          const link = await api<{ taskId: string; workspaceId: string; nodeId: string }>(
            '/local/consume',
            { id: id.slice(5) },
          )
          if (ended) return
          const dest = link.taskId || 'new'
          if (link.taskId) sessionStorage.setItem('join:' + link.taskId, link.workspaceId)
          history.replaceState(null, '', '#' + dest)
          setHome({ ...data, local: link })
          select(dest)
          return
        }
        if (id === 'devices') {
          go('general')
          showDevices(true)
          return
        }
        if (id.startsWith('pair/')) return
        if (!id) {
          go('general')
          return
        }
        if (
          id &&
          !id.startsWith('review/') &&
          ![
            'new',
            'discuss',
            'teams',
            'agents',
            'review',
            'skills',
            'archive',
            'projects',
            'evolution',
            'research',
          ].includes(id)
        ) {
          const page = await api<Room>(
            '/tasks/' + (id === 'general' ? data.generalId : id) + '?after=' + (current?.task.seq ?? 0),
          )
          if (ended) return
          current = { ...page, events: [...(current?.events ?? []), ...page.events] }
          setRoom(current)
        }
      } catch (e: any) {
        if (ended) return
        if (e.status === 404) {
          setRoom(undefined)
          showNotes(undefined)
          go('general')
          alert('房间不存在或访问权限已收回')
        } else if (e.status === 401) {
          login(false)
          setHome(undefined)
        } else alert(e.message)
      } finally {
        running = false
        if (dirty && !ended) {
          dirty = false
          void refresh()
        }
      }
    }
    function open() {
      ws = new WebSocket('wss://' + location.host + '/ws/web')
      ws.onopen = () => connect(true)
      ws.onmessage = (e) => {
        if (e.data !== 'refresh') {
          const signal = JSON.parse(e.data)
          if (signal.type === 'local' && signal.workspaceId) {
            showDevices(false)
            if (id !== 'teams' && id !== 'agents') go('new')
            setDraft((n) => n + 1)
          }
        }
        void refresh()
      }
      ws.onclose = (e) => {
        if (!ended) {
          connect(false)
          if (e.code === 4001) login(false)
          else timeout = window.setTimeout(open, 1800)
        }
      }
    }
    void refresh()
    open()
    return () => {
      ended = true
      clearTimeout(timeout)
      ws.close()
    }
  }, [auth, id])
  async function run(fn: () => Promise<void>) {
    lock(true)
    alert('')
    try {
      await fn()
      return true
    } catch (e) {
      alert((e as Error).message)
      return false
    } finally {
      lock(false)
    }
  }
  if (id.startsWith('device-login/')) return <div className="login">正在核对已绑定的助手…</div>
  if (id === 'install') return <InstallGuide />
  if (id.startsWith('join-team/'))
    return (
      <JoinTeam
        key={id}
        code={id.slice('join-team/'.length)}
        enter={(teamId) => {
          history.replaceState(null, '', '#teams')
          setHome(undefined)
          login(true)
          go('teams', { teamId })
        }}
      />
    )
  if (!auth)
    return (
      <Login
        notice={error}
        onLogin={(joined) => {
          if (joined) go(joined)
          alert('')
          login(true)
        }}
      />
    )
  if (!home) return <div className="login">{error || '正在连接中心机…'}</div>
  const archive = (id: string, archived: boolean) => {
    const owner = home.owner
    void run(async () => {
      const { archivedAt } = await api<{ archivedAt: number | null }>('/tasks/' + id + '/archive', {
        archived,
      })
      setHome((prev) =>
        prev?.owner === owner
          ? {
              ...prev,
              tasks: prev.tasks.map((t) =>
                t.id === id ? { ...t, archivedAt: archivedAt ?? undefined } : t,
              ),
            }
          : prev,
      )
      showArchive({ id, archived, owner })
    })
  }
  const openDevices = () => {
    toggleMenu(false)
    showDevices(true)
  }
  const openNotes = () => {
    toggleMenu(false)
    showNotes('')
  }
  return (
    <div className="shell">
      {menu && <button aria-label="收起菜单" className="shade" onClick={() => toggleMenu(false)} />}
      <Sidebar
        id={id}
        menu={menu}
        archive={archive}
        busy={busy}
        home={home}
        go={go}
        notes={openNotes}
        devices={openDevices}
        logout={() =>
          run(async () => {
            await api('/logout', {})
            setHome(undefined)
            go('')
            login(false)
          })
        }
      />
      <div className="content">
        <ConversationBar
          {...{ home, id, connected, room, details, archive, busy }}
          notes={openNotes}
          devices={openDevices}
          menu={() => toggleMenu(true)}
          toggle={() => toggleDetails(!details)}
        />
        {error && (
          <div role="alert">
            {error}
            <button className="plain" onClick={() => alert('')}>
              <X />
            </button>
          </div>
        )}
        <div className="body">
          {id === 'evolution' ? (
            <Evolution key={home.owner} home={home} />
          ) : id === 'research' ? (
            <ResearchPage key={home.owner} home={home} />
          ) : id === 'projects' ? (
            <Projects home={home} go={go} />
          ) : id === 'archive' ? (
            <ArchivePage
              key={preset?.archiveKey ?? 'all'}
              initial={preset?.archiveKey}
              {...{ home, go, archive, busy }}
            />
          ) : id === 'skills' ? (
            <SkillLibrary home={home} />
          ) : id === 'review' || id.startsWith('review/') ? (
            <ReviewStart
              key={id}
              home={home}
              origin={id.split('/')[1]}
              initial={preset}
              busy={busy}
              create={(data) => run(async () => go((await api<{ id: string }>('/tasks', data)).id))}
            />
          ) : id === 'agents' ? (
            <Agents home={home} go={go} run={run} busy={busy} />
          ) : id === 'teams' ? (
            <Teams home={home} initial={preset} choose={go} run={run} busy={busy} />
          ) : id.startsWith('pair/') ? (
            <Pair code={id.slice(5)} go={go} />
          ) : id === 'discuss' ? (
            <Discussion
              initial={preset}
              home={home}
              busy={busy}
              create={(data) => run(async () => go((await api<{ id: string }>('/tasks', data)).id))}
            />
          ) : id === 'new' ? (
            <NewTask
              initial={preset}
              key={draft + '-' + (home.local?.workspaceId ?? '')}
              home={home}
              busy={busy}
              devices={() => showDevices(true)}
              create={(data) => run(async () => go((await api<{ id: string }>('/tasks', data)).id))}
            />
          ) : room?.task.skillReview ? (
            <SkillReviewRoom room={room} key={room.task.id} />
          ) : room?.task.review ? (
            <ReviewRoom
              home={home}
              room={room}
              owner={home.owner}
              busy={busy}
              act={(a) =>
                run(async () => {
                  await api('/tasks/' + room.task.id + '/actions', {
                    ...a,
                    revision: room.task.revision,
                  })
                })
              }
            />
          ) : (
            room && (
              <RoomView
                go={go}
                drafts={drafts.current}
                note={showNotes}
                home={home}
                key={room.task.id}
                room={room}
                details={details}
                close={() => toggleDetails(false)}
                busy={busy}
                act={(a) =>
                  run(async () => {
                    await api('/tasks/' + room.task.id + '/actions', {
                      ...a,
                      revision: room.task.revision,
                    })
                  })
                }
              />
            )
          )}
        </div>
      </div>
      {notice && notice.owner === home.owner && (
        <div className="archive-notice" role="status">
          <span>{notice.archived ? '会话已归档' : '已恢复到最近会话'}</span>
          <button
            className="plain"
            disabled={busy}
            onClick={() => {
              showArchive(undefined)
              archive(notice.id, !notice.archived)
            }}
          >
            撤销
          </button>
          <button className="plain" aria-label="关闭归档提示" onClick={() => showArchive(undefined)}>
            <X />
          </button>
        </div>
      )}
      {notes !== undefined && (
        <KnowledgePanel
          home={home}
          sharedOwner={room?.projectAccess ? (room.task.teamId ?? room.task.owner) : undefined}
          initial={room?.task.general || !room?.projectAccess ? undefined : room?.task.project}
          seed={notes}
          close={() => showNotes(undefined)}
        />
      )}
      {devices && <Devices {...{ home, busy, run, go }} close={() => showDevices(false)} />}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
