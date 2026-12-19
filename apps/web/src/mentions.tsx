import { useState, useRef, useEffect } from 'react'
import {
  AtSign,
  Check,
  ChevronDown,
  Search,
  UsersRound,
  UserPlus,
  X,
  Sparkles,
  MessagesSquare,
} from 'lucide-react'
import { canAsk, type Member, type Room } from '../../../packages/protocol/index.ts'
import { memberName, names, targetName, type Home } from './catalog.ts'
import { Avatar } from './ui.tsx'

type Recipient = {
  id: string
  name: string
  detail: string
  chip: string
  agent?: Member['agent']
  blocked?: string
  group: '房间 AI' | '讨论用户' | '同项目 · 发送时加入'
}
export function recipients({ task: t, participants }: Room, home: Home): Recipient[] {
  const shared = t.teamId ? (home.teams.find((tm) => tm.id === t.teamId)?.targets ?? []) : []
  const members = t.members.filter((m) => canAsk(t, m, home.owner))
  const list: Recipient[] = members.map((m) => ({
    id: m.id,
    agent: m.agent,
    name: memberName(m),
    group: '房间 AI',
    chip: [memberName(m), m.sponsor ?? m.nodeName].join(' · '),
    detail: [m.sponsor, m.nodeName, m.bot ? names[m.agent] : '', m.bot?.temporary ? '临时分身' : '']
      .filter(Boolean)
      .join(' · '),
    blocked: shared.find((x) => x.shareId === m.shareId)?.blocked,
  }))
  for (const person of participants)
    if (person !== home.owner)
      list.push({
        id: 'user:' + person,
        name: person,
        chip: person,
        detail: person === t.owner ? '房主 · 仅提醒本人' : '仅提醒本人，不唤醒 AI',
        group: '讨论用户',
      })
  if (t.discussion)
    for (const x of shared) {
      if (x.project !== t.project || members.some((m) => !m.bot?.temporary && m.shareId === x.shareId))
        continue
      list.push({
        id: 'share:' + x.shareId,
        name: targetName(x),
        chip: targetName(x) + ' · ' + x.owner,
        agent: x.agent,
        group: '同项目 · 发送时加入',
        detail: x.owner + ' · ' + x.nodeName + ' / ' + x.alias,
        blocked: x.blocked,
      })
    }
  return list
}
export function toggleMention(ids: string[], id: string) {
  if (ids.includes(id)) return ids.filter((x) => x !== id)
  if (id === 'all') return ['all']
  return [...ids.filter((x) => x !== 'all'), id]
}
type PickerProps = { list: Recipient[]; selected: string[]; select: (value: string[]) => void }
export function Chips({ list, selected, select }: PickerProps) {
  if (!selected.length) return null
  return (
    <div className="mention-chips" aria-label="已选接收人">
      {selected.map((id) => {
        const item = list.find((x) => x.id === id)
        const label = id === 'all' ? '所有人' : (item?.chip ?? '已退出或撤回')
        return (
          <button
            key={id}
            type="button"
            className={
              'mention-chip' + (id === 'all' ? ' everyone' : id.startsWith('user:') ? ' human' : '')
            }
            onClick={() => select(toggleMention(selected, id))}
            aria-label={'取消点名 ' + label}
          >
            <AtSign />
            <span>{label}</span>
            {item?.blocked && <em>{item.blocked}</em>}
            {id.startsWith('share:') && <em>发送时加入</em>}
            <X />
          </button>
        )
      })}
      {selected.length > 1 && (
        <button className="plain clear-recipients" onClick={() => select([])}>
          清空
        </button>
      )}
    </div>
  )
}
export function MentionPicker({
  list,
  selected,
  select,
  show,
  toggle,
  focus,
  defaultText,
  moderated,
  discussion,
  round,
}: PickerProps & {
  show: boolean
  toggle: (on: boolean) => void
  focus: () => void
  defaultText: string
  moderated: boolean
  discussion: boolean
  round: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [search, find] = useState('')
  const [cursor, move] = useState(0)
  useEffect(() => {
    if (!show) return
    find('')
    move(0)
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) toggle(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [show])
  function done() {
    toggle(false)
    focus()
  }
  const query = search.trim().toLowerCase()
  const people = list.filter((x) => x.id.startsWith('user:')).length
  const ai = list.filter((x) => !x.blocked && x.group === '房间 AI').length
  const rows = list.filter((x) => (x.name + ' ' + x.detail).toLowerCase().includes(query))
  const everyone = selected.includes('all')
  const label = everyone ? '所有人' : selected.length ? '已点名 ' + selected.length + ' 位' : defaultText
  return (
    <>
      <div className="recipient-picker" ref={box}>
        <button
          type="button"
          className={'plain recipient' + (selected.length ? ' picked' : '')}
          aria-label="接收人"
          aria-haspopup="listbox"
          aria-expanded={show}
          onClick={() => toggle(!show)}
        >
          {moderated && !selected.length ? <Sparkles /> : <AtSign />}
          <span>{label}</span>
          <ChevronDown />
        </button>
        {show && (
          <div
            className="recipient-pop"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                done()
              }
            }}
          >
            <label className="roster-search">
              <Search />
              <input
                aria-label="搜索接收人"
                autoFocus
                value={search}
                placeholder="搜索 AI、昵称、角色或主机"
                onChange={(e) => {
                  find(e.target.value)
                  move(0)
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length) {
                    e.preventDefault()
                    const next = (cursor + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
                    move(next)
                    box.current
                      ?.querySelectorAll('[role=option]')
                      [next]?.scrollIntoView({ block: 'nearest' })
                  }
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    if (query === '所有人' || query === 'all') {
                      select(['all'])
                      done()
                    } else if (rows[cursor] && !rows[cursor].blocked) {
                      select(toggleMention(selected, rows[cursor].id))
                      if (!e.shiftKey) done()
                    }
                  }
                }}
              />
            </label>
            {(!query || '所有人'.includes(query) || 'all'.includes(query)) && (
              <button
                className="mention-everyone"
                onClick={() => {
                  select(['all'])
                  done()
                }}
              >
                <UsersRound />
                <b>@所有人</b>
                <small>
                  {ai} 位 AI · {people} 位用户
                </small>
              </button>
            )}
            {discussion && ai > 1 && !query && (
              <button
                className="mention-everyone"
                onClick={() => {
                  round()
                  done()
                }}
              >
                <MessagesSquare />
                <b>交流一轮</b>
                <small>全体 AI · 仅讨论</small>
              </button>
            )}
            <div role="listbox" aria-label="选择接收人" aria-multiselectable="true">
              {rows.map((x, i) => {
                const marked = selected.includes(x.id)
                return (
                  <div key={x.id}>
                    {x.group !== rows[i - 1]?.group && <small className="picker-group">{x.group}</small>}
                    <button
                      role="option"
                      aria-selected={marked}
                      className={cursor === i ? 'hovered' : ''}
                      disabled={!!x.blocked}
                      onClick={() => {
                        select(toggleMention(selected, x.id))
                        move(i)
                      }}
                    >
                      <Avatar agent={x.agent} name={x.name} person={!x.agent ? x.name : undefined} />
                      <div>
                        <b>{x.name}</b>
                        <small>{x.detail}</small>
                      </div>
                      {x.blocked ? (
                        <small>{x.blocked}</small>
                      ) : (
                        <span className="recipient-check">
                          {marked ? <Check /> : x.id.startsWith('share:') ? <UserPlus /> : null}
                        </span>
                      )}
                    </button>
                  </div>
                )
              })}
              {!rows.length && <small className="picker-group">没有匹配的成员</small>}
            </div>
            <div className="mention-bar">
              <button className="plain" onClick={() => select([])} disabled={!selected.length}>
                清空
              </button>
              <small>
                {everyone ? '所有人' : selected.length ? '已选 ' + selected.length + ' 位' : '可以多选'}
              </small>
              <button className="primary" onClick={done}>
                完成
              </button>
            </div>
          </div>
        )}
      </div>
      {!discussion && (
        <button
          type="button"
          className="plain all-shortcut"
          aria-pressed={everyone}
          title="通知本群用户和可用 AI"
          onClick={() => {
            select(toggleMention(selected, 'all'))
            done()
          }}
        >
          @所有人
        </button>
      )}
    </>
  )
}
