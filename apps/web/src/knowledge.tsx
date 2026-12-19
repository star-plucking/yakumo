import { useEffect, useState } from 'react'
import { BookOpen, Folder, PenLine, Plus, Share2, Trash2, X } from 'lucide-react'
import type { Knowledge } from '../../../packages/protocol/index.ts'
import type { Home } from './catalog.ts'
export function KnowledgePanel({
  home,
  initial,
  seed,
  close,
  sharedOwner: initialOwner = home.owner,
}: {
  home: Home
  sharedOwner?: string
  initial?: string
  seed?: string
  close: () => void
}) {
  const folders = home.devices
    .filter((d) => d.enabled)
    .flatMap((d) =>
      d.workspaces.map((w) => ({
        nodeId: d.id,
        workspaceId: w.id,
        name: d.name + ' / ' + w.alias,
        project: w.project,
        key: d.id + '/' + w.id,
      })),
    )
  const projects = [
    ...[...new Set(folders.map((w) => w.project))].map((project) => ({ project, owner: home.owner })),
    ...home.sharedProjects,
    ...home.teams.flatMap((t) => t.projects.map((project) => ({ project, owner: t.id }))),
  ]
  const [selected, choose] = useState(initial ? { owner: initialOwner, project: initial } : projects[0])
  const sharedOwner = selected?.owner
  const project = selected?.project
  const showOwner = (owner: string) => home.teams.find((t) => t.id === owner)?.name ?? owner
  const guest = sharedOwner !== home.owner
  const selection = projects.findIndex((x) => x.owner === sharedOwner && x.project === project)
  const [items, setItems] = useState<Knowledge[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, edit] = useState(!!seed)
  const [version, setVersion] = useState('')
  const [scope, setScope] = useState('')
  const [label, setLabel] = useState('')
  const [value, setValue] = useState(seed?.slice(0, 1500) ?? '')
  const locations = guest ? [] : folders.filter((w) => w.project === project)
  const query =
    '/api/knowledge?owner=' + encodeURIComponent(sharedOwner) + '&project=' + encodeURIComponent(project)
  const folder = (n: Knowledge) =>
    locations.find((w) => w.nodeId === n.nodeId && w.workspaceId === n.workspaceId)
  useEffect(() => {
    if (!project) return
    let active = true
    fetch(query)
      .then((r) => r.json())
      .then((data) => {
        if (active) {
          if (data.error) {
            setItems([])
            setError(data.error)
          } else setItems(data)
        }
      })
    return () => {
      active = false
    }
  }, [query, home])
  function begin(n?: Knowledge, share = false) {
    setLabel(n?.label ?? '')
    setValue(n?.value ?? '')
    setScope(n && !share ? (folder(n)?.key ?? '') : '')
    setVersion(share ? '' : (n?.version ?? ''))
    edit(true)
    setError('')
  }
  async function save(data: object) {
    setBusy(true)
    const res = await fetch('/api/knowledge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...data, project, owner: sharedOwner }),
    })
    const result = await res.json()
    setBusy(false)
    if (!res.ok) {
      setError(result.error)
      return
    }
    setError('')
    edit(false)
    const latest = await (await fetch(query)).json()
    if (!latest.error) setItems(latest)
  }
  return (
    <div className="modal">
      <div className="knowledge" role="dialog" aria-label="项目记忆">
        <header>
          <h2>
            <BookOpen />
            {guest && sharedOwner ? showOwner(sharedOwner) + ' · ' : ''}项目记忆
          </h2>
          <button className="plain" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </header>
        {!projects.length ? (
          <small>请先登记项目工作区。</small>
        ) : (
          <>
            <div className="note-bar">
              <select
                aria-label="选择项目"
                value={selection}
                disabled={editing}
                onChange={(e) => {
                  setItems([])
                  setError('')
                  choose(projects[Number(e.target.value)])
                }}
              >
                {projects.map((p, i) => (
                  <option key={i} value={i}>
                    {p.owner === home.owner ? p.project : showOwner(p.owner) + ' / ' + p.project}
                  </option>
                ))}
              </select>
              {!editing && (
                <button className="primary" onClick={() => begin()}>
                  <Plus />
                  添加记忆
                </button>
              )}
            </div>
            <p>
              项目共享条目供同一项目的所有 Agent 使用。文件夹条目保存在中心机，只发给指定设备与目录中的
              Agent。
            </p>
            {error && <p className="danger">{error}</p>}
            {editing ? (
              <form
                className="memo-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  const f = locations.find((x) => x.key === scope)
                  save({
                    label,
                    value,
                    version,
                    scope: f ? 'folder' : 'project',
                    nodeId: f?.nodeId,
                    workspaceId: f?.workspaceId,
                  })
                }}
              >
                <label>
                  可见范围
                  <select disabled={!!version} value={scope} onChange={(e) => setScope(e.target.value)}>
                    <option value="">项目共享 · 所有设备</option>
                    {locations.map((f) => (
                      <option key={f.key} value={f.key}>
                        仅 {f.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  标题
                  <input
                    required
                    autoFocus
                    readOnly={!!version}
                    placeholder="例如导出规范"
                    maxLength={80}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                  />
                </label>
                <label>
                  内容
                  <textarea
                    required
                    rows={5}
                    maxLength={1500}
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                </label>
                <div>
                  <button
                    type="button"
                    onClick={() => {
                      edit(false)
                      setError('')
                    }}
                  >
                    取消
                  </button>
                  <button className="primary" disabled={busy || !label.trim() || !value.trim()}>
                    保存
                  </button>
                </div>
              </form>
            ) : (
              <>
                {!items.length && (
                  <div className="empty-notes">暂无条目。可从讨论消息中摘录共识，或在这里添加。</div>
                )}
                {items.map((n) => (
                  <section key={n.version}>
                    <small>
                      {n.workspaceId ? (
                        <>
                          <Folder />
                          {folder(n)?.name ?? '原工作区'}
                        </>
                      ) : (
                        <>
                          <Share2 /> 项目共享
                        </>
                      )}
                    </small>
                    <header>
                      <strong>{n.label}</strong>
                      <div>
                        {n.workspaceId && (
                          <button className="plain" onClick={() => begin(n, true)}>
                            分享至项目
                          </button>
                        )}
                        <button
                          className="plain"
                          aria-label={'编辑 ' + n.label}
                          onClick={() => begin(n)}
                        >
                          <PenLine />
                        </button>
                        <button
                          className="plain"
                          aria-label={'删除 ' + n.label}
                          onClick={() =>
                            confirm('删除「' + n.label + '」？') &&
                            save({ ...n, scope: n.workspaceId ? 'folder' : 'project', remove: true })
                          }
                        >
                          <Trash2 />
                        </button>
                      </div>
                    </header>
                    <p>{n.value}</p>
                    <small>
                      {n.author} · {new Date(n.updated).toLocaleString('zh-CN')}
                      {n.source && (
                        <a href={'#' + n.source} onClick={close}>
                          来源房间
                        </a>
                      )}
                    </small>
                  </section>
                ))}
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
