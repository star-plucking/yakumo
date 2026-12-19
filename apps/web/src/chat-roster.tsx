import { useState } from 'react'
import { Check, Plus, Search } from 'lucide-react'
import { type Home, type Target, chatRoster, targetKey, targetName, hostLabel } from './catalog.ts'
import { Avatar } from './ui.tsx'

export function ChatRoster({
  home,
  teamId,
  project,
  list,
  selected,
  busy,
  onChoose,
}: {
  home: Home
  teamId?: string
  project: string
  list: Target[]
  selected?: string[]
  busy: boolean
  onChoose: (x: Target) => void
}) {
  const [query, search] = useState('')
  const { rows, keys } = chatRoster(home, teamId, project, list, query)
  return (
    <div className="chat-roster">
      {(list.length > 6 || query) && (
        <label className="roster-search">
          <Search />
          <input
            type="search"
            placeholder="搜索成员、主机或目录"
            aria-label="搜索 AI 成员"
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault()
            }}
          />
        </label>
      )}
      <div className="peer-list">
        {rows.map((x) => {
          const id = targetKey(x)
          const active = selected?.includes(id)
          return (
            <button
              type="button"
              key={id}
              disabled={busy || !!x.blocked}
              aria-pressed={active}
              className={active ? 'chosen' : ''}
              onClick={() => onChoose(x)}
            >
              <Avatar agent={x.agent} name={x.botName} />
              <div>
                <strong>{targetName(x)}</strong>
                {keys.has(id) && <small className="recent-label">最近</small>}
                <small title={hostLabel(x)}>{hostLabel(x)}</small>
              </div>
              {x.blocked ? (
                <small>{x.blocked}</small>
              ) : selected ? (
                <span className="choice-mark">{active && <Check />}</span>
              ) : (
                <Plus />
              )}
            </button>
          )
        })}
      </div>
      {!rows.length && <small>没有匹配的成员</small>}
    </div>
  )
}
