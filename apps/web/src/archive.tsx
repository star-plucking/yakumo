import { useState } from 'react'
import { Archive, ArchiveRestore, CheckSquare2, MessagesSquare, ScanSearch, Search } from 'lucide-react'
import type { Home, Navigate, ArchiveThread } from './catalog.ts'
import { Status } from './ui.tsx'

export function ArchivePage({
  initial,
  home,
  go,
  archive,
  busy,
}: {
  initial?: string
  home: Home
  go: Navigate
  archive: ArchiveThread
  busy: boolean
}) {
  const [query, search] = useState('')
  const [project, choose] = useState(initial ?? '')
  const [kind, pick] = useState('全部')
  const saved = home.tasks.filter((t) => t.archivedAt).sort((a, b) => b.archivedAt! - a.archivedAt!)
  const projectKey = (t: Home['tasks'][number]) => JSON.stringify([t.teamId ?? t.owner, t.project])
  const projects = new Map(saved.map((t) => [projectKey(t), t]))
  const current = projects.has(project) ? project : ''
  const items = saved.filter(
    (t) =>
      (!current || projectKey(t) === current) &&
      (kind === '全部' || kind === (t.isReview ? '评审' : t.discussion ? '聊天' : '任务')) &&
      [
        t.title,
        t.goal,
        t.preview,
        t.project,
        t.owner,
        ...t.participants,
        home.teams.find((g) => g.id === t.teamId)?.name,
      ]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  return (
    <main className="archive-page">
      <div className="archive-inner">
        <header>
          <h1>
            已归档{' '}
            <small>
              {items.length === saved.length ? saved.length : items.length + ' / ' + saved.length} 个会话
            </small>
          </h1>
          <p>仅对你生效。新消息仍会送达，恢复后会话回到最近列表。</p>
        </header>
        {!!saved.length && (
          <div className="archive-tools">
            <div className="find-room">
              <Search />
              <input
                type="search"
                aria-label="搜索已归档会话"
                placeholder="搜索标题、项目或成员"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </div>
            <select aria-label="按项目筛选归档" value={current} onChange={(e) => choose(e.target.value)}>
              <option value="">全部项目</option>
              {[...projects].map(([key, t]) => (
                <option key={key} value={key}>
                  {t.project} ·{' '}
                  {home.teams.find((tm) => tm.id === t.teamId)?.name ??
                    (t.owner === home.owner ? '个人' : t.owner + ' 分享')}
                </option>
              ))}
            </select>
            <div className="thread-filters">
              {['全部', '聊天', '任务', '评审'].map((x) => (
                <button key={x} aria-pressed={x === kind} onClick={() => pick(x)}>
                  {x}
                </button>
              ))}
            </div>
          </div>
        )}
        {items.length ? (
          <div className="archive-list">
            {items.map((t) => {
              const group = home.teams.find((g) => g.id === t.teamId)
              const Icon = t.isReview ? ScanSearch : t.discussion ? MessagesSquare : CheckSquare2
              return (
                <section className="archive-item" key={t.id}>
                  <button className="archive-open" onClick={() => go(t.id)} title={t.title ?? t.goal}>
                    <span className={'thread-glyph ' + (t.discussion ? 'group' : t.state)}>
                      <Icon />
                    </span>
                    <span className="archive-text">
                      <span>
                        <strong>{t.title ?? t.goal}</strong>
                        {!!t.mentionCount && <span className="mention-count">@{t.mentionCount}</span>}
                        {t.awaitingFirstMessage && t.state === 'working' ? (
                          <small>{t.discussion ? '待发言' : '待启动'}</small>
                        ) : (
                          <Status state={t.state} />
                        )}
                      </span>
                      <small>
                        {[
                          group?.name,
                          t.project,
                          t.isReview ? '评审' : t.discussion ? '聊天' : '任务',
                          t.owner,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                      {t.preview && t.preview !== t.goal && (
                        <span>{t.preview.replace(/[*_`#]/g, '')}</span>
                      )}
                    </span>
                  </button>
                  <div className="archive-actions">
                    <time>{new Date(t.archivedAt!).toLocaleDateString('zh-CN')} 归档</time>
                    <button
                      disabled={busy}
                      aria-label={'恢复 ' + (t.title || t.goal)}
                      onClick={() => archive(t.id, false)}
                    >
                      <ArchiveRestore />
                      恢复
                    </button>
                  </div>
                </section>
              )
            })}
          </div>
        ) : (
          <section className="archive-empty">
            <Archive />
            <h2>{saved.length ? '没有匹配的归档' : '暂无归档'}</h2>
            {saved.length ? (
              <button
                className="link"
                onClick={() => {
                  search('')
                  choose('')
                  pick('全部')
                }}
              >
                清除筛选
              </button>
            ) : (
              <p>打开聊天、任务或评审，点击右上角的「归档」就能收在这里。</p>
            )}
          </section>
        )}
      </div>
    </main>
  )
}
