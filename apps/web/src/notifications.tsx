import { Incoming } from './invitations.tsx'
import { useEffect, useRef, useState } from 'react'
import brand from '../../../packages/protocol/brand.json' with { type: 'json' }
import { createPortal } from 'react-dom'
import {
  Bell,
  BellRing,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  ClipboardCheck,
  Clock3,
  X,
} from 'lucide-react'
import { type Home, type Navigate } from './catalog.ts'
import './notifications.css'

const labels = {
  review: '待验收',
  done: '已完成',
  failed: '执行失败',
  unknown: '状态待核对',
  waiting: '等待继续',
  limit: '等待继续',
}
type Notice = NonNullable<Home['tasks'][number]['notice']> & { kind: keyof typeof labels }
type Item = Home['tasks'][number] & { notice: Notice }
const hasNotice = (t: Home['tasks'][number]): t is Item =>
  !!t.notice && Object.hasOwn(labels, t.notice.kind)
const when = (t: number) =>
  new Date(t).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

export function Notifications({ home, go }: { home: Home; go: Navigate }) {
  const [open, show] = useState(false)
  const [unreadOnly, filter] = useState(false)
  const [requesting, request] = useState(false)
  const [, redraw] = useState(0)
  const prefix = 'collab.notices.' + home.generalId + '.'
  const desktopKey = prefix + 'desktop'
  const supported = window.isSecureContext && 'Notification' in window
  const allowed = supported && Notification.permission === 'granted'
  const enabled = allowed && localStorage.getItem(desktopKey) === 'on'
  const all = home.tasks.filter(hasNotice)
  const recent = all.filter((t) => !t.archivedAt).sort((a, b) => b.notice.time - a.notice.time)
  const isRead = (t: Item) => Number(localStorage.getItem(prefix + t.id)) >= t.notice.seq
  const unread = recent.filter((t) => !isRead(t))
  const items = unreadOnly ? unread : recent
  const invites = (home.invitations ?? []).filter((i) => i.person === home.owner)
  const pending = invites.length + unread.length
  function mark(list: Item[]) {
    for (const t of list) if (!isRead(t)) localStorage.setItem(prefix + t.id, String(t.notice.seq))
    redraw((n) => n + 1)
  }
  function visit(t: Item) {
    mark([t])
    show(false)
    go(t.id)
  }
  async function toggle() {
    if (enabled) localStorage.removeItem(desktopKey)
    else {
      request(true)
      if (allowed || (await Notification.requestPermission()) === 'granted')
        localStorage.setItem(desktopKey, 'on')
      request(false)
    }
    redraw((n) => n + 1)
  }
  useEffect(() => {
    const storage = (e: StorageEvent) => {
      if (e.key?.startsWith(prefix)) redraw((n) => n + 1)
    }
    window.addEventListener('storage', storage)
    return () => window.removeEventListener('storage', storage)
  }, [prefix])
  const previous = useRef(new Map(all.map((t) => [t.id, t.notice.seq])))
  useEffect(() => {
    for (const t of home.tasks.filter(hasNotice)) {
      const { seq, kind } = t.notice
      if ((previous.current.get(t.id) ?? 0) >= seq) continue
      previous.current.set(t.id, seq)
      const key = prefix + 'sent.' + t.id
      if (!enabled || t.archivedAt || Number(localStorage.getItem(key)) >= seq || isRead(t)) continue
      localStorage.setItem(key, String(seq))
      const n = new Notification(brand.name + ' · ' + labels[kind], {
        tag: key,
        body: t.project + ' · 点击查看任务',
        icon: '/favicon.png',
      })
      n.onclick = () => {
        n.close()
        window.focus()
        visit(t)
      }
    }
  }, [home.tasks, enabled, prefix])

  return (
    <>
      <button
        className={'plain sc-notice-bell' + (open ? ' open' : '')}
        title={pending ? pending + ' 条未读通知和邀请' : '任务通知'}
        type="button"
        aria-label="任务通知"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          filter(false)
          show(true)
        }}
      >
        <Bell />
        {pending > 0 && <span aria-label={pending + ' 条未读'}>{pending > 99 ? '99+' : pending}</span>}
      </button>
      {open &&
        createPortal(
          <div
            className="modal sc-notice-layer"
            onKeyDown={(e) => {
              if (e.key === 'Escape') show(false)
            }}
            onClick={(e) => {
              if (e.target === e.currentTarget) show(false)
            }}
          >
            <div className="sc-notices" role="dialog" aria-modal="true" aria-label="任务通知">
              <header>
                <h2>
                  任务通知{' '}
                  <small>
                    {unread.length} 条未读{invites.length > 0 && ' · ' + invites.length + ' 条邀请'}
                  </small>
                </h2>
                <button
                  className="plain"
                  aria-label="关闭任务通知"
                  onClick={() => show(false)}
                  autoFocus
                >
                  <X />
                </button>
              </header>
              <div className="sc-notice-filters">
                <button type="button" aria-pressed={!unreadOnly} onClick={() => filter(false)}>
                  全部
                </button>
                <button type="button" aria-pressed={unreadOnly} onClick={() => filter(true)}>
                  未读
                </button>
                <button
                  type="button"
                  className="link"
                  disabled={!unread.length}
                  onClick={() => mark(unread)}
                >
                  <CheckCheck />
                  全部已读
                </button>
              </div>
              <div className="sc-notice-list">
                <Incoming items={invites} go={go} close={() => show(false)} />
                {!items.length && !invites.length && (
                  <div className="sc-notice-empty">
                    <Bell />
                    <strong>{unreadOnly ? '没有未读通知' : '暂无任务通知'}</strong>
                    <small>任务完成、失败或等待你处理时会出现在这里。</small>
                  </div>
                )}
                {items.map((t) => {
                  const kind = t.notice.kind
                  const Icon =
                    kind === 'review'
                      ? ClipboardCheck
                      : kind === 'done'
                        ? CircleCheck
                        : kind === 'failed' || kind === 'unknown'
                          ? CircleAlert
                          : Clock3
                  return (
                    <button
                      type="button"
                      key={t.id}
                      className={'sc-notice-row' + (isRead(t) ? '' : ' unread')}
                      onClick={() => visit(t)}
                    >
                      <span className={'sc-notice-icon ' + kind}>
                        <Icon />
                      </span>
                      <span className="sc-notice-text">
                        <span>
                          <b>{labels[kind]}</b>
                          <time>{when(t.notice.time)}</time>
                        </span>
                        <strong>{t.title || t.goal}</strong>
                        <small>
                          {t.project}
                          {t.isReview ? ' · 交叉评审' : ''}
                        </small>
                      </span>
                      <ChevronRight />
                    </button>
                  )
                })}
              </div>
              <footer>
                <div>
                  <BellRing />
                  <div>
                    <strong>浏览器桌面通知</strong>
                    <small>
                      {!supported
                        ? '当前浏览器或连接不支持通知'
                        : Notification.permission === 'denied'
                          ? '浏览器已阻止通知，可在网站设置中更改。'
                          : '仅当前账号和浏览器生效。关闭网页后可使用助手托盘提醒。'}
                    </small>
                  </div>
                </div>
                {supported && Notification.permission !== 'denied' && (
                  <button
                    type="button"
                    disabled={requesting}
                    className={enabled ? '' : 'primary'}
                    onClick={toggle}
                  >
                    {enabled ? '关闭桌面通知' : '开启桌面通知'}
                  </button>
                )}
              </footer>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
