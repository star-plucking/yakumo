import { useState } from 'react'
import { Blocks, Check, Copy, PenLine, Plus, Trash2, X, Sparkles, Search } from 'lucide-react'
import type { Skill, Task } from '../../../packages/protocol/index.ts'
import type { Home, Act } from './catalog.ts'
import { api } from './ui.tsx'
import { Learning } from './learning.tsx'
import { NativeLibrary } from './native-skills.tsx'
export const skillRefs = (list: Skill[]) => list.map(({ id, version }) => ({ id, version }))

export function SkillSelect({
  home,
  teamId,
  value,
  change,
}: {
  home: Home
  teamId?: string
  value: Skill[]
  change: (next: Skill[]) => void
}) {
  const options = home.skills.filter(
    (x) => !x.disabled && (x.builtin || (x.teamId ?? '') === (teamId ?? '')),
  )
  return (
    <div className="skill-select">
      <div className="skill-title">
        <Blocks />
        <strong>技能</strong>
        <small>可多选</small>
        <a href="#skills" target="_blank" rel="noopener">
          管理技能
        </a>
      </div>
      <div>
        {options.map((x) => {
          const on = value.some((y) => y.id === x.id)
          return (
            <button
              type="button"
              key={x.id}
              aria-pressed={on}
              title={x.summary || x.instructions}
              onClick={() => change(on ? value.filter((v) => v.id !== x.id) : [...value, x])}
            >
              {on ? <Check /> : <Plus />}
              {x.name}
            </button>
          )
        })}
      </div>
      {value.map((x) => (
        <details key={x.id}>
          <summary>
            {x.name} · v{x.version}
          </summary>
          <p>{x.instructions}</p>
        </details>
      ))}
    </div>
  )
}
export function RoomSkills({ home, task, act }: { home: Home; task: Task; act: Act }) {
  const [selected, choose] = useState<Skill[]>()
  const owner = task.owner === home.owner
  const skills = (task.skills ?? []).filter(
    (x) => !owner || home.skills.some((s) => s.id === x.id && !s.disabled),
  )
  const n = skills.length
  if (!owner && !n) return null
  return (
    <>
      <button
        className={'plain room-skills' + (n ? ' chosen' : '')}
        onClick={() => choose(skills)}
        aria-label="房间技能"
        title="房间技能"
      >
        <Blocks />
        <span>技能{n ? ' ' + n : ''}</span>
      </button>
      {selected && (
        <div className="modal">
          <div role="dialog" aria-label="选择房间技能" className="skill-modal">
            <header>
              <h2>房间技能</h2>
              <button className="plain" aria-label="关闭" onClick={() => choose(undefined)}>
                <X />
              </button>
            </header>
            {owner ? (
              <>
                <p>从下一轮开始使用。当前房间成员可看到已选技能。</p>
                <SkillSelect home={home} teamId={task.teamId} value={selected} change={choose} />
                <div className="review-actions">
                  <button onClick={() => choose([])}>清空选择</button>
                  <button
                    className="primary"
                    onClick={async () => {
                      if (await act({ action: 'skills', skills: skillRefs(selected) })) choose(undefined)
                    }}
                  >
                    应用到房间
                  </button>
                </div>
              </>
            ) : (
              selected.map((s) => (
                <section key={s.id}>
                  <h3>
                    {s.name} · v{s.version}
                  </h3>
                  <p>{s.instructions}</p>
                </section>
              ))
            )}
          </div>
        </div>
      )}
    </>
  )
}

export function SkillEditor({
  home,
  skill,
  initial = '',
  close,
}: {
  home: Home
  skill?: Skill
  initial?: string
  close: () => void
}) {
  const [name, setName] = useState(skill?.name ?? '')
  const [summary, setSummary] = useState(skill?.summary ?? '')
  const [body, setBody] = useState(skill?.instructions ?? initial)
  const [scope, setScope] = useState(skill?.teamId ?? '')
  const [error, show] = useState('')
  const [busy, lock] = useState(false)
  return (
    <div className="modal">
      <div className="skill-modal" role="dialog" aria-label="编辑技能">
        <header>
          <h2>{skill?.id ? '编辑技能' : '新建技能'}</h2>
          <button className="plain" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </header>
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            lock(true)
            try {
              await api('/skills', {
                id: skill?.id || undefined,
                version: skill?.version,
                name,
                summary,
                instructions: body,
                teamId: scope || undefined,
              })
              close()
            } catch (e) {
              show((e as Error).message)
            } finally {
              lock(false)
            }
          }}
        >
          <label>
            技能名称
            <input
              required
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如，接口兼容性检查"
            />
          </label>
          <label>
            使用范围
            <select value={scope} onChange={(e) => setScope(e.target.value)} disabled={!!skill?.id}>
              <option value="">个人空间</option>
              {home.teams.map((t) => (
                <option value={t.id} key={t.id}>
                  {t.name} · 团队共享
                </option>
              ))}
            </select>
          </label>
          <label>
            何时使用
            <input
              value={summary}
              maxLength={200}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="简述适用场景"
            />
          </label>
          <label>
            操作方法
            <textarea
              rows={7}
              required
              value={body}
              maxLength={6000}
              onChange={(e) => setBody(e.target.value)}
              placeholder="写清检查顺序、需要验证的证据、输出格式，或粘贴 Markdown。"
            />
          </label>
          <small>
            {scope ? '团队成员可以查看和选用这份技能。' : '个人技能仅在自己的空间选择。'}{' '}
            已选用的房间保留当时的版本。
          </small>
          {body.length > 6000 && <p role="alert">请将方法精简到 6000 字以内再保存。</p>}
          {error && <p role="alert">{error}</p>}
          <button
            className="primary"
            disabled={!name.trim() || !body.trim() || body.length > 6000 || busy}
          >
            保存技能
          </button>
        </form>
      </div>
    </div>
  )
}

export function SkillLibrary({ home }: { home: Home }) {
  const [edit, setEdit] = useState<Skill | null>()
  const [tab, showTab] = useState('common')
  const [filter, setFilter] = useState('')
  const [query, search] = useState('')
  const [error, show] = useState('')
  const scope = (x: Skill) =>
    x.builtin ? '内置' : x.teamId ? home.teams.find((t) => t.id === x.teamId)?.name : '个人'
  const items = home.skills.filter(
    (x) =>
      (!filter || (x.builtin ? 'builtin' : (x.teamId ?? 'personal')) === filter) &&
      [x.name, x.instructions, x.summary].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <main className="library-page">
      <div className="library-inner">
        <header className="review-header">
          <div>
            <h1>技能库</h1>
            <p>把常用方法写一次，在聊天、开发和交叉评审中复用。</p>
          </div>
          {tab === 'common' && (
            <button className="primary" onClick={() => setEdit(null)}>
              <Plus />
              新建技能
            </button>
          )}
        </header>
        <div className="review-tabs library-tabs">
          <button aria-pressed={tab === 'common'} onClick={() => showTab('common')}>
            通用技能
          </button>
          <button aria-pressed={tab === 'native'} onClick={() => showTab('native')}>
            原生技能
          </button>
          <button aria-pressed={tab === 'learning'} onClick={() => showTab('learning')}>
            沉淀候选
          </button>
        </div>
        {tab === 'learning' ? (
          <Learning home={home} />
        ) : tab === 'native' ? (
          <NativeLibrary home={home} />
        ) : (
          <>
            <div className="skill-filters">
              <div className="find-room">
                <Search />
                <input
                  placeholder="查找技能"
                  type="search"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </div>
              <select
                aria-label="筛选技能范围"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">全部技能</option>
                <option value="builtin">内置</option>
                <option value="personal">个人</option>
                {home.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
            {error && <p role="alert">{error}</p>}
            <div className="skill-grid">
              {items.map((x) => (
                <section key={x.id}>
                  <header>
                    <span className="avatar">{x.builtin ? <Sparkles /> : <Blocks />}</span>
                    <div>
                      <h3>{x.name}</h3>
                      <small>
                        {scope(x)} · v{x.version}
                        {x.builtin ? '' : ' · ' + x.author}
                        {x.disabled && ' · 已停用'}
                        {x.source && (
                          <>
                            {' '}
                            ·{' '}
                            <a href={'#' + x.source.taskId}>
                              来源 v{x.source.revision} #{x.source.seq}
                            </a>
                          </>
                        )}
                      </small>
                    </div>
                  </header>
                  <p>{x.summary || x.instructions.slice(0, 100)}</p>
                  <details>
                    <summary>查看方法</summary>
                    <p>{x.instructions}</p>
                  </details>
                  <div className="skill-ops">
                    <button
                      className="link"
                      onClick={() =>
                        setEdit({ ...x, id: '', name: x.name + ' 副本', teamId: undefined })
                      }
                    >
                      <Copy />
                      另存为
                    </button>
                    {!x.builtin && x.author === home.owner && (
                      <>
                        <button
                          className="plain"
                          onClick={async () => {
                            try {
                              await api('/skills', { ...x, disabled: !x.disabled })
                            } catch (e) {
                              show((e as Error).message)
                            }
                          }}
                        >
                          {x.disabled ? '启用' : '停用'}
                        </button>
                        <button className="plain" onClick={() => setEdit(x)}>
                          <PenLine />
                          编辑
                        </button>
                        <button
                          className="plain danger"
                          aria-label={'删除 ' + x.name}
                          onClick={async () => {
                            if (!confirm('从技能库删除「' + x.name + '」？历史房间保留当时的版本。'))
                              return
                            try {
                              await api('/skills', { ...x, remove: true })
                            } catch (e) {
                              show((e as Error).message)
                            }
                          }}
                        >
                          <Trash2 />
                        </button>
                      </>
                    )}
                  </div>
                </section>
              ))}
            </div>
            {!items.length && <p>没有匹配的技能。</p>}
          </>
        )}
      </div>
      {edit !== undefined && (
        <SkillEditor home={home} skill={edit ?? undefined} close={() => setEdit(undefined)} />
      )}
    </main>
  )
}
