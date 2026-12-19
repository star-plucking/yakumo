import { useState } from 'react'
import { createPortal } from 'react-dom'
import { MoreHorizontal, Pin, PinOff, X, Archive, Check } from 'lucide-react'
import { api } from './ui.tsx'
import type { Home, ArchiveThread } from './catalog.ts'
type Thread = Home['tasks'][number]
export function ThreadSettings({
  item,
  archive,
  busy,
}: {
  item: Thread
  archive: ArchiveThread
  busy: boolean
}) {
  const [title, set] = useState<string>()
  const [error, warn] = useState('')
  const [saving, lock] = useState(false)
  async function change(patch: object) {
    lock(true)
    try {
      await api('/tasks/' + item.id + '/preferences', patch)
      set(undefined)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      lock(false)
    }
  }
  const name = item.title || item.goal
  return (
    <>
      <button
        className="plain archive-quick"
        aria-label={'会话操作 ' + name}
        title="重命名、置顶或归档"
        onClick={() => {
          set(item.title ?? '')
          warn('')
        }}
      >
        <MoreHorizontal />
      </button>
      {title !== undefined &&
        createPortal(
          <div
            className="modal"
            onKeyDown={(e) => {
              if (e.key === 'Escape') set(undefined)
            }}
          >
            <div className="thread-editor" role="dialog" aria-label="会话设置">
              <header>
                <h2>会话设置</h2>
                <button className="plain" aria-label="关闭会话设置" onClick={() => set(undefined)}>
                  <X />
                </button>
              </header>
              <small>{item.project} · 仅对自己生效，原任务目标保持不变</small>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  void change({ title: title.trim() })
                }}
              >
                <label>
                  会话名称
                  <input
                    maxLength={80}
                    autoFocus
                    value={title}
                    placeholder={item.goal}
                    onChange={(e) => set(e.target.value)}
                  />
                </label>
                <div>
                  <button type="button" className="link" onClick={() => set('')}>
                    使用原名
                  </button>
                  <button className="primary" disabled={saving || title.trim() === (item.title ?? '')}>
                    <Check />
                    保存名称
                  </button>
                </div>
              </form>
              <button disabled={saving} onClick={() => change({ pinned: !item.pinnedAt })}>
                {item.pinnedAt ? <PinOff /> : <Pin />}
                {item.pinnedAt ? '取消置顶' : '置顶会话'}
              </button>
              <button
                disabled={busy || saving}
                onClick={() => {
                  archive(item.id, true)
                  set(undefined)
                }}
              >
                <Archive />
                归档会话
              </button>
              {error && <p role="alert">{error}</p>}
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
