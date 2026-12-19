import { useState } from 'react'
import { Check, UserPlus, X } from 'lucide-react'
import type { Invitation } from '../../../packages/protocol/invitations.ts'
import {
  type Home,
  type Navigate,
  type Target,
  hostLabel,
  targetKey,
  targetName,
  recentTargets,
} from './catalog.ts'
import { api } from './ui.tsx'
import './invitations.css'

const scopes = { room: '仅本房间', project: '整个项目', team: '团队' }
export function RecentPeople({
  home,
  target,
  scope,
  label,
  members,
}: {
  home: Home
  target: string
  scope: Invitation['scope']
  label: string
  members: string[]
}) {
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const sent = (home.invitations ?? []).filter(
    (i) =>
      i.owner === home.owner &&
      i.scope === scope &&
      (scope === 'project' ? i.label === label : i.target === target),
  )
  const people = (home.recentPeople ?? []).filter((p) => p !== home.owner && !members.includes(p))
  if (!people.length) return null
  async function send(person: string, withdraw?: Invitation) {
    lock(true)
    warn('')
    try {
      if (withdraw) await api('/invitations/' + withdraw.id, { action: 'withdraw' })
      else await api('/invitations', { person, target, scope })
    } catch (e) {
      warn((e as Error).message)
    } finally {
      lock(false)
    }
  }
  return (
    <div className="yk-recent">
      <small>最近邀请 · 点击姓名发送站内邀请（{scopes[scope]}）</small>
      <div>
        {people.map((person) => {
          const pending = sent.find((i) => i.person === person)
          return pending ? (
            <span className="yk-pending" key={person}>
              {person} · 待接受
              <button
                type="button"
                className="plain"
                disabled={busy}
                onClick={() => send(person, pending)}
                aria-label={'撤回对 ' + person + ' 的邀请'}
              >
                撤回
              </button>
            </span>
          ) : (
            <button
              type="button"
              key={person}
              disabled={busy}
              aria-label={'邀请 ' + person}
              onClick={() => send(person)}
            >
              <UserPlus />
              {person}
            </button>
          )
        })}
      </div>
      {error && <p className="danger">{error}</p>}
    </div>
  )
}

export function Incoming({
  items,
  go,
  close,
}: {
  items: Invitation[]
  go: Navigate
  close: () => void
}) {
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  async function respond(i: Invitation, action: 'accept' | 'decline') {
    lock(true)
    warn('')
    try {
      const result = await api<Invitation>('/invitations/' + i.id, { action })
      if (action === 'accept') {
        close()
        if (result.scope === 'team') go('teams', { teamId: result.target })
        else go(result.target)
      }
    } catch (e) {
      warn((e as Error).message)
    } finally {
      lock(false)
    }
  }
  if (!items.length) return null
  return (
    <div className="yk-incoming">
      {items.map((i) => (
        <div key={i.id}>
          <strong>
            {i.owner} 邀请你加入「{i.label}」
          </strong>
          <small>
            {scopes[i.scope]}
            {i.scope === 'room' && ' · #' + i.target.slice(0, 8)} ·{' '}
            {new Date(i.expires).toLocaleString('zh-CN', {
              month: 'numeric',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}{' '}
            前有效
          </small>
          <footer>
            <button
              type="button"
              className="plain"
              disabled={busy}
              onClick={() => respond(i, 'decline')}
            >
              <X />
              拒绝
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => respond(i, 'accept')}
            >
              <Check />
              接受邀请
            </button>
          </footer>
        </div>
      ))}
      {error && <p className="danger">{error}</p>}
    </div>
  )
}

export function RecentAgents({
  home,
  teamId,
  project,
  list,
  selected = [],
  onChoose,
  session = false,
  busy,
  verb = '选择',
}: {
  home: Home
  teamId?: string
  project: string
  list: Target[]
  selected?: string[]
  onChoose: (t: Target) => void
  session?: boolean
  busy: boolean
  verb?: string
}) {
  const recent = recentTargets(home, teamId, project, list, session)
  if (!recent.length) return null
  return (
    <div className="yk-recent">
      <small>最近邀请 · 点击{verb}</small>
      <div>
        {recent.map((x) => {
          const id = targetKey(x)
          return (
            <button
              type="button"
              key={id}
              disabled={busy || selected.includes(id)}
              onClick={() => onChoose(x)}
            >
              {selected.includes(id) ? <Check /> : <UserPlus />}
              <span>
                {targetName(x)}
                <small>{hostLabel(x)}</small>
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
