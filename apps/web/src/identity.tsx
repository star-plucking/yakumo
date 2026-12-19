import { useEffect, useState } from 'react'
import { ArrowUpRight, NotebookPen, X } from 'lucide-react'
import type { Stage } from '../../../packages/protocol/index.ts'
import { type Home, type Target, type Navigate, targetName } from './catalog.ts'
import { api, Avatar, labels, stages } from './ui.tsx'
import './identity.css'

type Inbox = {
  id: string
  inbox: {
    taskId: string
    queued: number
    active: number
    direct: boolean
    received?: number
    last?: Stage
  }[]
}
export function IdentityCard({
  target,
  home,
  go,
  close,
}: {
  target: Target
  home: Home
  go: Navigate
  close: () => void
}) {
  const device = home.devices.find((d) => d.id === target.nodeId)
  const canNote = !!(device?.online && device.identities)
  const [data, setData] = useState<Inbox>()
  const [note, edit] = useState<string>()
  const [saved, ack] = useState('')
  const [busy, lock] = useState(false)
  const [error, report] = useState('')
  const ref = {
    nodeId: target.nodeId,
    workspaceId: target.workspaceId,
    agent: target.agent,
    botId: target.botId,
  }
  useEffect(() => {
    let closed = false
    api<Inbox>('/identity', ref).then(
      (x) => {
        if (!closed) setData(x)
      },
      (e) => {
        if (!closed) report(e.message)
      },
    )
    return () => {
      closed = true
    }
  }, [home])
  useEffect(() => {
    if (!canNote) return
    api<{ value: string }>('/identity/notes', ref).then(
      (x) => {
        edit(x.value)
        ack(x.value)
      },
      (e) => report(e.message),
    )
  }, [canNote])
  async function save() {
    lock(true)
    report('')
    try {
      const { value } = await api<{ value: string }>('/identity/notes', { ...ref, value: note!.trim() })
      edit(value)
      ack(value)
    } catch (e) {
      report((e as Error).message)
    } finally {
      lock(false)
    }
  }
  const byId = new Map(home.tasks.map((t) => [t.id, t]))
  const rows =
    data?.inbox.flatMap((item) => {
      const task = byId.get(item.taskId)
      return task ? [{ ...item, task }] : []
    }) ?? []
  const latest = rows.find(
    (x) => x.direct && !x.task.archivedAt && ['working', 'waiting'].includes(x.task.state),
  )
  return (
    <div className="modal">
      <div className="identity-card" role="dialog" aria-label="智能体档案">
        <header>
          <Avatar agent={target.agent} />
          <div>
            <h2>{targetName(target)}</h2>
            <small>
              {target.nodeName} / {target.alias} · {data?.id.slice(0, 8)}
            </small>
          </div>
          <button className="plain" onClick={close} aria-label="关闭">
            <X />
          </button>
        </header>
        {error && <p className="danger">{error}</p>}
        <div className="id-bar">
          <strong>收件箱</strong>
          <span>
            {rows.reduce((n, x) => n + x.queued, 0)} 排队 · {rows.reduce((n, x) => n + x.active, 0)}{' '}
            执行中
          </span>
          {latest && (
            <button className="link" onClick={() => go(latest.taskId)}>
              继续上次私聊 <ArrowUpRight />
            </button>
          )}
        </div>
        <div className="id-history">
          {data && !rows.length && <small>还没有对话或任务</small>}
          {rows.map(({ task: t, queued, active, last, direct, received }) => (
            <button key={t.id} className="plain" onClick={() => go(t.id)}>
              <span>
                <b>{t.title || t.goal}</b>
                <small>
                  {[
                    t.archivedAt ? '已归档' : '',
                    t.project,
                    t.teamId ? home.teams.find((x) => x.id === t.teamId)?.name : '',
                    direct ? '私聊' : t.discussion ? '讨论' : t.isReview ? '评审' : '任务',
                    received ? '已收 #' + received : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              <small>
                {active
                  ? '执行中'
                  : queued
                    ? '排队中'
                    : t.state !== 'working'
                      ? labels[t.state]
                      : t.awaitingFirstMessage
                        ? '待发言'
                        : last
                          ? stages[last]
                          : '待回复'}
              </small>
            </button>
          ))}
        </div>
        <div className="id-bar">
          <strong>
            <NotebookPen />
            专业笔记
          </strong>
          <small>保存在此主机，仅自己可见</small>
        </div>
        {canNote ? (
          <>
            <textarea
              rows={4}
              aria-label="专业笔记"
              placeholder="记录这个 AI 的工作约定。需要时可带入新对话草稿。"
              maxLength={4000}
              value={note ?? ''}
              disabled={busy || note === undefined}
              onChange={(e) => edit(e.target.value)}
            />
            <div className="id-bar">
              <small>不会自动发给 AI 或团队</small>
              {saved && (
                <button
                  className="link"
                  disabled={!!target.blocked || note !== saved}
                  onClick={() => go('discuss', { teamId: '', target, notebook: saved })}
                >
                  带入新对话草稿
                </button>
              )}
              <button
                className="primary"
                disabled={busy || note === undefined || note === saved}
                onClick={save}
              >
                {busy
                  ? '保存中'
                  : !note && saved
                    ? '删除笔记'
                    : note === saved && saved
                      ? '已保存'
                      : '保存笔记'}
              </button>
            </div>
          </>
        ) : (
          <small>{device?.online ? '请更新助手后使用笔记' : '主机上线后可查看笔记'}</small>
        )}
      </div>
    </div>
  )
}
