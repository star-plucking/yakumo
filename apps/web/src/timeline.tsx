import { useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronRight,
  Download,
  FileText,
  Folder,
  GitPullRequest,
  BookOpen,
  Copy,
  ArrowDown,
  Sparkles,
  AtSign,
  Blocks,
} from 'lucide-react'
import {
  MessageBody,
  MessageButtons,
  MessageDialog,
  CompareButton,
  type MessageOptions,
  type MessagePanel,
} from './message-actions.tsx'
import { MessageFiles } from './message-files.tsx'
import type { Room, Artifact, RoomEvent } from '../../../packages/protocol/index.ts'
import { Avatar, verbs, stages, api } from './ui.tsx'
import { SkillEditor } from './skills.tsx'
import { memberName, names, type Home } from './catalog.ts'

export function FileCard({ id, file }: { id: string; file: Artifact }) {
  return (
    <a
      className="file"
      href={'/api/tasks/' + id + '/files/' + file.id}
      download={file.name}
      title={
        'SHA-256 ' +
        file.sha256 +
        '\n运行 ' +
        file.runId +
        '\n基线 ' +
        file.base +
        '\n输入 ' +
        file.inputs.join(', ')
      }
    >
      <span className={'icon ' + file.kind}>
        {file.kind === 'patch' ? <GitPullRequest /> : <FileText />}
      </span>
      <div>
        <strong>{file.name}</strong>
        <small>
          v{file.revision} · {file.size.toLocaleString()} B · {file.sha256.slice(0, 8)}
        </small>
      </div>
      <Download />
    </a>
  )
}

function CopyText({ text }: { text: string }) {
  const [copied, mark] = useState(false)
  return (
    <button
      className="plain"
      title={copied ? '已复制' : '复制消息'}
      aria-label="复制消息"
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        mark(true)
        setTimeout(() => mark(false), 1600)
      }}
    >
      {copied ? <Check /> : <Copy />}
    </button>
  )
}
const hidden = new Set([
  'edited',
  'queued',
  'received',
  'accepted',
  'access',
  'pending',
  'stopped',
  'workspace',
])
const day = (n: number) =>
  new Date(n).toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  })
export function Timeline({
  room,
  note,
  home,
  ...options
}: MessageOptions & {
  room: Room
  note: (text: string) => void
  home: Home
}) {
  const { task, events } = room
  const viewer = home.owner
  const [capture, setCapture] = useState<string>()
  const member = (id: string) => task.members.find((m) => m.id === id)
  const [panel, open] = useState<MessagePanel>()
  const bySeq = new Map(events.map((e) => [e.seq, e]))
  const byRun = new Map(room.runs.map((r) => [r.id, r]))
  const edits = new Map<number, RoomEvent[]>()
  const answers = new Map<number, RoomEvent[]>()
  const sourceOf = (e: RoomEvent) => e.sourceSeq ?? (e.runId ? byRun.get(e.runId)?.sourceSeq : undefined)
  for (const e of events) {
    if (e.editOf) {
      if (!edits.has(e.editOf)) edits.set(e.editOf, [])
      edits.get(e.editOf)!.push(e)
    }
    if (e.kind === 'completed' && task.discussion && e.text) {
      const seq = sourceOf(e)
      if (!seq || !bySeq.has(seq) || !member(e.actor)) continue
      if (!answers.has(seq)) answers.set(seq, [])
      answers.get(seq)!.push(e)
    }
  }
  function shown(e: RoomEvent) {
    const edit = edits.get(e.seq)?.at(-1)
    return edit ? { ...e, seq: edit.seq, text: edit.text, time: edit.time, editOf: e.seq } : e
  }
  const stream = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [away, setAway] = useState(false)
  function jump() {
    if (stream.current) {
      stream.current.scrollTop = stream.current.scrollHeight
      follow.current = true
      setAway(false)
    }
  }
  useEffect(() => {
    if (follow.current) jump()
  }, [task.seq])
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (follow.current) jump()
    })
    observer.observe(stream.current!)
    return () => observer.disconnect()
  }, [])
  function locate(seq: number) {
    const el = stream.current?.querySelector<HTMLElement>('[data-seq="' + seq + '"]')
    if (!el) return
    el.scrollIntoView({ block: 'center' })
    el.animate([{ background: '#fff3c9' }, { background: 'transparent' }], { duration: 1600 })
  }
  const next = room.unreadMentions[0]
  async function readMention() {
    locate(next)
    await api('/tasks/' + task.id + '/read-mentions', { through: next })
  }
  function line(e: RoomEvent) {
    const current = shown(e)
    const ref = e.replyTo ? bySeq.get(e.replyTo) : undefined
    const quoted = ref?.editOf ? bySeq.get(ref.editOf) : ref
    const oldQuote = quoted && shown(quoted).seq !== ref?.seq
    const inReplyTo = ref && member(ref.actor)
    const job = e.runId ? byRun.get(e.runId) : undefined
    const source = e.kind === 'completed' ? bySeq.get(sourceOf(e) ?? -1) : undefined
    const original = source?.editOf ? bySeq.get(source.editOf) : source
    const group = answers.get(source?.seq ?? current.seq)
    const question = source ?? current
    const m = member(e.actor),
      mine = !m && e.actor === viewer
    const ids = e.targets ?? (e.target ? [e.target] : [])
    const namesOfAI = ids
      .map((id) => member(id))
      .filter((x) => x !== undefined)
      .map((x) => [memberName(x), x.sponsor].filter(Boolean).join(' · '))
    const addressed = e.everyone ? ['所有人'] : [...namesOfAI, ...(e.mentions ?? [])]
    if (e.kind === 'regenerate') return <div className="system">{e.text}</div>
    if (e.kind === 'permission')
      return (
        <div className="permission-event">
          <span>{e.text}</span>
          {e.sourceSeq && (
            <button className="link" title="定位授权消息" onClick={() => locate(e.sourceSeq!)}>
              查看消息
            </button>
          )}
        </div>
      )
    if (e.kind === 'route')
      return (
        <div className="host-decision">
          <button className="plain" onClick={() => locate(e.sourceSeq!)} title="定位原消息">
            <Sparkles />
            大总管{namesOfAI.length ? '邀请了 ' + namesOfAI.join('、') : '未唤醒 AI'}
          </button>
          <small>{e.text}</small>
        </div>
      )
    if (e.link)
      return (
        <a className="related" href={'#' + e.link}>
          <Folder />
          <span>{e.text}</span>
          <ChevronRight />
        </a>
      )
    if (e.kind === 'artifact')
      return (
        <div className="shared">
          <FileCard id={task.id} file={task.artifacts.find((f) => f.id === e.artifactId)!} />
        </div>
      )
    const time = new Date(e.time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    if (
      e.actor === 'system' ||
      ['done', 'stopping', 'join', 'leave', 'share', 'people'].includes(e.kind)
    )
      return (
        <div className="system">
          {task.discussion && e.kind === 'join' && m && e.text === '加入平级讨论'
            ? memberName(m) + ' 加入了群聊'
            : e.text}
          <time>{time}</time>
        </div>
      )
    return (
      <article
        className={e.kind + (mine ? ' mine' : '') + (e.mentions?.includes(viewer) ? ' tagged-me' : '')}
      >
        <Avatar m={m} manager={!!m && task.general} person={m ? undefined : e.actor} />
        <div className="entry">
          <header>
            <b>{m ? (task.general ? '大主管' : memberName(m)) : e.actor}</b>
            {m && (
              <small>
                {[m.bot ? names[m.agent] : '', m.sponsor, m.nodeName].filter(Boolean).join(' · ')}
              </small>
            )}
            {verbs[e.kind] && (!task.discussion || e.kind !== 'goal') && <em>{verbs[e.kind]}</em>}
            {e.kind === 'completed' && job?.execution && <em>本机执行</em>}
            <time>{time}</time>
            {source && original && shown(original).seq !== source.seq && (
              <button
                className="link sc-history"
                title="查看回答时的提问版本"
                onClick={() => open({ kind: 'history', source: original, highlight: source.seq })}
              >
                基于旧提问
              </button>
            )}
            {current !== e && (
              <button
                className="link sc-history"
                onClick={() => open({ kind: 'history', source: e })}
                title="查看修改记录"
              >
                已编辑
              </button>
            )}
            {group && group.length > 1 && (e.kind !== 'completed' || e === group.at(-1)) && (
              <CompareButton
                count={group.length}
                show={() => open({ kind: 'compare', source: question })}
              />
            )}
          </header>
          <div className="copy">
            {ref && (
              <button
                className="sc-quote"
                title={oldQuote ? '查看引用时的版本' : '定位引用消息'}
                onClick={() =>
                  oldQuote
                    ? open({ kind: 'history', source: quoted!, highlight: ref.seq })
                    : locate(ref.editOf ?? ref.seq)
                }
              >
                <strong>
                  {inReplyTo ? (task.general ? '大主管' : memberName(inReplyTo)) : ref.actor}
                  {oldQuote ? ' · 引用时的版本' : ''}
                </strong>
                <span>{ref.text}</span>
              </button>
            )}
            {!task.general && addressed.length > 0 && (
              <div className="message-address">
                {addressed.map((label, i) => (
                  <span key={i} className="mention">
                    @{label}
                  </span>
                ))}
              </div>
            )}
            {e.parallel?.map((part) => {
              const person = member(part.id)
              return (
                <div className="sc-parallel" key={part.id}>
                  <b>{person ? [memberName(person), person.nodeName].join(' · ') : '已退出成员'}</b>
                  <span>{part.instruction}</span>
                </div>
              )
            })}
            {job?.nativeSkills?.map((sk) => (
              <span key={sk.id} className="native-used">
                {sk.label}
              </span>
            ))}
            {!!e.attachments?.length && <MessageFiles task={task} ids={e.attachments} />}
            <MessageBody text={current.text} />
          </div>
          <div className="message-ops">
            <CopyText text={current.text} />
            <MessageButtons
              {...options}
              task={task}
              viewer={viewer}
              event={e}
              shown={current}
              open={open}
              question={original && job && !job.execution ? shown(original) : undefined}
            >
              {['message', 'completed', 'result', 'comment'].includes(e.kind) && (
                <button
                  className="plain"
                  title="另存为技能"
                  aria-label="另存为技能"
                  onClick={() => setCapture(current.text)}
                >
                  <Blocks />
                </button>
              )}
              {!task.general &&
                room.projectAccess &&
                ['message', 'completed', 'review', 'result'].includes(e.kind) && (
                  <button
                    className="plain save-note"
                    onClick={() => note(current.text)}
                    title="摘录到项目记忆"
                    aria-label="摘录到项目记忆"
                  >
                    <BookOpen />
                  </button>
                )}
            </MessageButtons>
          </div>
        </div>
      </article>
    )
  }
  let last = ''
  return (
    <div
      className="timeline"
      ref={stream}
      onScroll={(e) => {
        const el = e.currentTarget
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 75
        setAway(!follow.current)
      }}
    >
      {next !== undefined && (
        <button className="locate-mention" onClick={readMention} aria-label="定位下一条提到我的消息">
          <AtSign />
          有人提到我 · {room.unreadMentions.length}
        </button>
      )}
      {panel && (
        <MessageDialog
          task={task}
          panel={panel}
          versions={edits.get(panel.source.seq) ?? []}
          answers={answers.get(panel.source.seq) ?? []}
          act={options.act}
          close={() => open(undefined)}
          locate={locate}
        />
      )}
      {capture !== undefined && (
        <SkillEditor initial={capture} home={home} close={() => setCapture(undefined)} />
      )}
      <div className="feed" role="log" aria-label="消息记录">
        {task.awaitingFirstMessage && task.state === 'working' && (
          <div className="day">
            <span>
              {task.discussion
                ? task.members.length
                  ? task.moderator
                    ? '输入 @ 指定成员，或由大总管选人'
                    : task.members.length > 1
                      ? '直接发送给群内 AI，点上方头像指定谁回复'
                      : '发消息开始对话'
                  : '群聊已创建，可以先和团队聊天，输入 @ 邀请同项目 AI'
                : task.members[0]?.action
                  ? '任务已创建，等待确认运行'
                  : task.pendingForks?.length
                    ? '任务已创建，发送目标后主控和 ' + task.pendingForks.length + ' 个分身一起启动'
                    : '任务已创建，等待发起人发送目标'}
            </span>
          </div>
        )}
        {events
          .filter((e) => !hidden.has(e.kind) && (e.text || e.kind === 'artifact'))
          .map((e) => {
            const stamp = day(e.time),
              show = last !== stamp
            last = stamp
            return (
              <div key={e.seq} data-seq={e.seq}>
                {show && (
                  <div className="day">
                    <span>{stamp}</span>
                  </div>
                )}
                {line(e)}
              </div>
            )
          })}
        {!!task.moderator?.pending.length && (
          <div className="typing" role="status">
            <Avatar manager />
            <span>群聊大总管正在选择回答者</span>
            <div>
              <i />
              <i />
              <i />
            </div>
          </div>
        )}
        {room.runs
          .filter((r) => ['queued', 'received', 'pending', 'accepted'].includes(r.stage))
          .map((r) => {
            const m = member(r.memberId)!
            return (
              <div className="typing" key={r.id}>
                <Avatar m={m} manager={!!task.general} />
                <span>
                  {task.general ? '大主管' : memberName(m)} ·{' '}
                  {r.stage === 'accepted' ? '正在回复' : stages[r.stage]}
                </span>
                <div>
                  <i />
                  <i />
                  <i />
                </div>
              </div>
            )
          })}
        {task.state === 'review' && task.proposal && task.proposal.artifacts.length > 0 && (
          <div className="bundle">
            <strong>等待验收 · 第 {task.revision} 版</strong>
            {task.proposal.artifacts.map((id) => (
              <FileCard key={id} id={task.id} file={task.artifacts.find((f) => f.id === id)!} />
            ))}
          </div>
        )}
      </div>
      {away && (
        <button className="jump-latest" onClick={jump}>
          <ArrowDown />
          回到最新消息
        </button>
      )}
    </div>
  )
}
