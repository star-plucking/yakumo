import { useId, useState } from 'react'
import { Ellipsis, Columns2, FileSearch, PencilLine, RefreshCw, Reply, SquarePen, X } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { canAsk, type RoomEvent, type Task } from '../../../packages/protocol/index.ts'
import { canEdit, canReference, canRegenerate } from '../../../packages/protocol/message-actions.ts'
import { memberName, type Act } from './catalog.ts'
import { Avatar } from './ui.tsx'
import './message-actions.css'

export type MessageOptions = {
  onReply?: (e: RoomEvent) => void
  onConvert?: (e: RoomEvent, kind: 'new' | 'review') => void
  act?: Act
}
export type MessagePanel =
  | { kind: 'edit'; source: RoomEvent; current: RoomEvent }
  | { kind: 'history'; source: RoomEvent; highlight?: number }
  | { kind: 'compare'; source: RoomEvent }

export function MessageBody({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      components={{ img: () => null, a: (props) => <a {...props} target="_blank" rel="noreferrer" /> }}
    >
      {text}
    </Markdown>
  )
}
const stamp = (e: RoomEvent) =>
  new Date(e.time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function CompareButton({ count, show }: { count: number; show: () => void }) {
  return (
    <button type="button" className="sc-compare-link" onClick={show}>
      <Columns2 />
      对比 {count} 份回答
    </button>
  )
}

export function MessageButtons({
  task,
  viewer,
  event,
  shown,
  open,
  question,
  act,
  onReply,
  onConvert,
  children,
}: MessageOptions & {
  children: React.ReactNode
  task: Task
  viewer: string
  event: RoomEvent
  shown: RoomEvent
  open: (x: MessagePanel) => void
  question?: RoomEvent
}) {
  const [waiting, lock] = useState(false)
  const menu = useId()
  if (!canReference(event)) return children
  const active = !['cancelled', 'done', 'stopping'].includes(task.state)
  const ai = task.members.find((m) => m.id === event.actor)
  const extra = (
    <>
      {onConvert && (
        <>
          <button
            className="plain"
            title="转为开发任务"
            aria-label="转为开发任务"
            onClick={() => onConvert(shown, 'new')}
          >
            <SquarePen />
          </button>
          <button
            className="plain"
            title="转为交叉评审"
            aria-label="转为交叉评审"
            onClick={() => onConvert(shown, 'review')}
          >
            <FileSearch />
          </button>
        </>
      )}
      {children}
    </>
  )
  return (
    <>
      {active && onReply && (
        <button className="plain" title="引用回复" aria-label="引用回复" onClick={() => onReply(shown)}>
          <Reply />
        </button>
      )}
      {act && canEdit(task, event, viewer) && (
        <button
          className="plain"
          title="编辑消息"
          aria-label="编辑消息"
          onClick={() => open({ kind: 'edit', source: event, current: shown })}
        >
          <PencilLine />
        </button>
      )}
      {act &&
        question &&
        ai &&
        !ai.binding &&
        ai.role === 'peer' &&
        canAsk(task, ai, viewer) &&
        canRegenerate(task, question, viewer) && (
          <button
            className="plain"
            aria-label="重新生成回答"
            title="用最新问题重新生成，仅讨论"
            disabled={waiting}
            onClick={async () => {
              lock(true)
              await act({
                action: 'regenerate',
                seq: event.seq,
                expectedSeq: question.seq,
                messageId: crypto.randomUUID(),
              })
              lock(false)
            }}
          >
            <RefreshCw />
          </button>
        )}
      {task.discussion ? (
        <>
          <button
            type="button"
            className="plain"
            popoverTarget={menu}
            aria-label="更多消息操作"
            title="更多消息操作"
          >
            <Ellipsis />
          </button>
          <div
            popover="auto"
            className="chat-message-more"
            id={menu}
            onClick={(e) => e.currentTarget.hidePopover()}
          >
            {extra}
          </div>
        </>
      ) : (
        extra
      )}
    </>
  )
}

export function MessageDialog({
  task,
  panel,
  versions,
  answers,
  act,
  close,
  locate,
}: {
  task: Task
  panel: MessagePanel
  versions: RoomEvent[]
  answers: RoomEvent[]
  act?: Act
  close: () => void
  locate: (seq: number) => void
}) {
  const [text, write] = useState(panel.kind === 'edit' ? panel.current.text : '')
  const [saving, lock] = useState(false)
  const [error, warn] = useState('')
  const heading = panel.kind === 'edit' ? '编辑消息' : panel.kind === 'history' ? '编辑历史' : '对比回答'
  const current = versions.at(-1) ?? panel.source
  const stale = panel.kind === 'edit' && current.seq !== panel.current.seq
  const submit = async () => {
    if (panel.kind !== 'edit' || !act || !text.trim() || saving || stale) return
    lock(true)
    if (
      await act({
        action: 'edit_message',
        seq: panel.source.seq,
        expectedSeq: panel.current.seq,
        text: text.trim(),
        messageId: crypto.randomUUID(),
      })
    ) {
      close()
    } else {
      warn('未保存，请检查当前房间和消息版本。')
      lock(false)
    }
  }
  return (
    <div
      className="modal sc-message-layer"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !saving) close()
      }}
    >
      <div
        className={'sc-message-panel ' + (panel.kind === 'compare' ? 'sc-compare-panel' : '')}
        role="dialog"
        aria-label={heading}
        aria-modal="true"
      >
        <header>
          <h2>{heading}</h2>
          <button
            type="button"
            autoFocus={panel.kind !== 'edit'}
            disabled={saving}
            className="plain"
            aria-label="关闭消息面板"
            onClick={close}
          >
            <X />
          </button>
        </header>
        {panel.kind === 'edit' ? (
          <>
            <textarea
              autoFocus
              rows={6}
              aria-label="修改消息正文"
              maxLength={16000}
              value={text}
              onChange={(e) => write(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void submit()
                }
              }}
            />
            <p>保存后仅更新消息正文，保留原版本、点名对象和附件。不会重新执行或再次提醒。</p>
            {(stale || error) && (
              <p role="alert">{stale ? '其他窗口已更新这条消息，请重新打开编辑。' : error}</p>
            )}
            <footer>
              <button disabled={saving} onClick={close}>
                取消
              </button>
              <button
                className="primary"
                disabled={saving || stale || !text.trim() || text.trim() === panel.current.text}
                onClick={submit}
              >
                保存修改
              </button>
            </footer>
          </>
        ) : panel.kind === 'history' ? (
          [panel.source, ...versions].reverse().map((e) => (
            <section key={e.seq} className={e.seq === panel.highlight ? 'sc-highlight' : ''}>
              <strong>
                {e.seq === panel.highlight ? '引用版本 · ' : ''}
                {e.seq === panel.source.seq
                  ? '原始消息'
                  : e.seq === current.seq
                    ? '当前版本'
                    : '历史版本'}{' '}
                · {stamp(e)}
              </strong>
              <div className="copy">
                <MessageBody text={e.text} />
              </div>
            </section>
          ))
        ) : (
          <>
            <div className="sc-compare-question">
              <strong>
                {panel.source.actor} · {stamp(panel.source)} 提问
              </strong>
              <p>{panel.source.text}</p>
            </div>
            <div
              className="sc-compare-grid"
              style={{
                gridTemplateColumns: 'repeat(' + answers.length + ', minmax(min(310px, 82vw), 1fr))',
              }}
            >
              {answers.map((e, i) => {
                const m = task.members.find((m) => m.id === e.actor)!
                return (
                  <div className="sc-response" key={e.seq}>
                    <header>
                      <Avatar m={m} />
                      <div>
                        <b>{memberName(m)}</b>
                        <small>{[m.sponsor, m.nodeName, stamp(e)].filter(Boolean).join(' · ')}</small>
                      </div>
                    </header>
                    <div className="copy">
                      <MessageBody text={e.text} />
                    </div>
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        close()
                        locate(e.seq)
                      }}
                    >
                      定位第 {i + 1} 份回答
                    </button>
                  </div>
                )
              })}
            </div>
            <small>按回答时间排列。可横向滑动查看其他回答。</small>
          </>
        )}
      </div>
    </div>
  )
}
