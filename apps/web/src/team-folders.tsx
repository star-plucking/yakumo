import { useState } from 'react'
import { Folder, Monitor, MessageSquare, PenLine, Search, ScanSearch, UserRound } from 'lucide-react'
import type { Team, TeamTarget } from '../../../packages/protocol/index.ts'
import { targetName, type Selection } from './catalog.ts'
import { Avatar } from './ui.tsx'
import { teamFolders } from './team-directory.ts'
import './team-folders.css'

type Props = {
  team: Team
  viewer: string
  busy: boolean
  choose: (page: string, preset: Selection) => void
  unshare: (target: TeamTarget) => void
}
export function TeamFolders({ team, viewer, busy, choose, unshare }: Props) {
  const [project, setProject] = useState('')
  const [query, search] = useState('')
  const projects = [...new Set(team.targets.map((x) => x.project))]
  const active = projects.includes(project) ? project : ''
  const groups = teamFolders(team, active, query)
  const teamId = team.id
  return (
    <>
      <div className="tf-tools">
        <div className="find-room">
          <Search />
          <input
            type="search"
            aria-label="搜索团队共享目录"
            placeholder="目录、主机、成员或 AI"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <select aria-label="筛选团队项目" value={active} onChange={(e) => setProject(e.target.value)}>
          <option value="">全部项目</option>
          {projects.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </div>
      {!groups.length && (
        <div className="tf-empty">
          <p>没有匹配的共享目录</p>
          <button
            className="link"
            onClick={() => {
              search('')
              setProject('')
            }}
          >
            清除筛选
          </button>
        </div>
      )}
      {groups.map(({ project, folders }) => (
        <section key={project} className="tf-project" aria-label={project}>
          <header>
            <h3>{project}</h3>
            <small>{folders.length} 个目录</small>
          </header>
          <div className="tf-grid">
            {folders.map(({ key, owner, nodeName, alias, targets, count }) => (
              <article className="tf-card" key={key} aria-label={[owner, nodeName, alias].join(' · ')}>
                <div className="tf-heading">
                  <span className="tf-icon">
                    <Folder />
                  </span>
                  <div>
                    <div className="tf-title">
                      <strong>{alias}</strong>
                      <span className={count ? 'tf-status online' : 'tf-status'}>
                        <i />
                        {count ? '在线 · ' + count + ' 位可用' : targets[0].blocked}
                      </span>
                    </div>
                    <div className="tf-host">
                      <span>
                        <UserRound />
                        {owner}
                        {viewer === owner ? '（我）' : ''}
                      </span>
                      <span>
                        <Monitor />
                        {nodeName}
                      </span>
                    </div>
                  </div>
                </div>
                {targets.map((x) => (
                  <div className="tf-agent" key={x.shareId}>
                    <div className="tf-identity">
                      <Avatar agent={x.agent} name={x.botName} />
                      <div>
                        <b>{targetName(x)}</b>
                        <small>
                          {x.blocked ? x.blocked + ' · ' : ''}
                          {x.mode === 'work' ? '可派工' : '仅交流'}
                          {x.allowForks ? ' · 可分身' : ''}
                        </small>
                      </div>
                    </div>
                    <div className="tf-actions">
                      {owner === viewer && (
                        <button className="plain" disabled={busy} onClick={() => unshare(x)}>
                          撤回
                        </button>
                      )}
                      <button
                        disabled={!!x.blocked}
                        onClick={() => choose('discuss', { teamId, target: x })}
                      >
                        <MessageSquare />
                        聊天
                      </button>
                      {x.mode === 'work' && (
                        <>
                          <button
                            className="tf-work"
                            disabled={!!x.blocked}
                            onClick={() => choose('new', { teamId, target: x })}
                          >
                            <PenLine />
                            派工
                          </button>
                          {x.reviewCapable && (
                            <button
                              disabled={!!x.blocked}
                              onClick={() => choose('review', { teamId, target: x })}
                            >
                              <ScanSearch />
                              评审
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </article>
            ))}
          </div>
        </section>
      ))}
    </>
  )
}
