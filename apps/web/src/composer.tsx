import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Check, Square, PenLine, Brain, X } from 'lucide-react'
import { useMessageFiles } from './message-files.tsx'
import type { Room, RoomEvent, Member } from '../../../packages/protocol/index.ts'
import { memberName, managerOf, type Draft, type Home, type Act } from './catalog.ts'
import { recipients, MentionPicker, Chips } from './mentions.tsx'
import { ChatAccess } from './chat-access.tsx'
import type { Picks } from './native-skills.tsx'
export function Composer({
  home,
  room,
  busy,
  act,
  mention,
  select,
  starter,
  clearStarter,
  reply,
  setReply,
  drafts,
}: {
  drafts: Map<string, Draft>
  home: Home
  room: Room
  busy: boolean
  act: Act
  mention: string[]
  select: (ids: string[]) => void
  starter: string
  clearStarter: () => void
  reply?: RoomEvent
  setReply: (e?: RoomEvent) => void
}) {
  const { task: t } = room
  const owner = home.owner === t.owner
  const manager = managerOf(home)
  const saved = drafts.get(t.id)
  const files = useMessageFiles(saved?.files)
  const [plan, setPlan] = useState(saved?.plan ?? '')
  const [assign, edit] = useState<Record<string, string>>(saved?.assign ?? {})
  const [text, write] = useState(drafts.get(t.id)?.text ?? '')
  const [mode, setMode] = useState('message')
  const [goal, setGoal] = useState(t.goal)
  const [show, toggle] = useState(false)
  const [once, setOnce] = useState<string[]>(saved?.once ?? [])
  const [native, pickNative] = useState<Picks>(saved?.native ?? {})
  const [only, setOnly] = useState(saved?.only ?? false)
  useEffect(() => {
    setOnce((ids) => ids.filter((id) => mention.includes(id)))
    pickNative((picks) =>
      Object.fromEntries(Object.entries(picks).filter(([key]) => mention.includes(key))),
    )
  }, [mention])
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (reply) {
      setMode('message')
      box.current?.focus()
    }
  }, [reply])
  const prevTargets = useRef(mention)
  useEffect(() => {
    if (prevTargets.current !== mention) {
      setPlan('')
      edit({})
      prevTargets.current = mention
    }
  }, [mention])
  const quoted = t.members.find((m) => m.id === reply?.actor)
  const invitations: Member[] =
    home.defaultExecution && t.teamId
      ? (home.teams.find((team) => team.id === t.teamId)?.targets ?? [])
          .filter(
            (x) =>
              x.chatPermissions &&
              x.mode === 'work' &&
              x.owner === home.owner &&
              !x.blocked &&
              x.project === t.project &&
              mention.includes('share:' + x.shareId),
          )
          .map((x) => ({
            id: 'share:' + x.shareId,
            role: 'peer',
            nodeId: x.nodeId,
            nodeName: x.nodeName,
            agent: x.agent,
            sponsor: x.owner,
            delivery: x.delivery,
            workspaceId: x.workspaceId,
            bot: x.botName ? { id: x.botId!, name: x.botName, duty: '' } : undefined,
          }))
      : []
  const members = [...t.members, ...invitations]
  const candidates = (
    mention.length ? mention.flatMap((id) => members.filter((m) => m.id === id)) : t.members
  ).filter(
    (m) =>
      m.role === 'peer' &&
      !m.binding &&
      (m.sponsor ?? t.owner) === home.owner &&
      (m.id.startsWith('share:') ||
        once.includes(m.id) ||
        (m.chatGrant &&
          (mention.length || t.moderator || t.members.length === 1 || m.chatGrant.inherited))),
  )
  const multi = plan === 'parallel'
  const tasks = candidates.map((m) => ({ id: m.id, instruction: assign[m.id]?.trim() ?? '' }))
  const canPlan = !!mention.length && candidates.length > 1 && !only
  const validPlan =
    only ||
    !plan ||
    (canPlan &&
      (multi
        ? tasks.every((j) => j.instruction) &&
          new Set(tasks.map((j) => j.instruction)).size === tasks.length
        : candidates.some((m) => m.id === plan)))
  const defaultActor =
    candidates.find((m) => once.includes(m.id)) ??
    candidates.find((m) => native[m.id]?.length) ??
    candidates[0]
  const working = room.runs.some((r) => ['queued', 'received', 'pending', 'accepted'].includes(r.stage))
  const list = recipients(room, home)
  const pending = t.awaitingFirstMessage && !t.discussion
  const defaultText = t.moderator
    ? room.moderatorOnline
      ? '总管选人'
      : '总管离线'
    : t.discussion
      ? list.some((x) => x.group === '房间 AI' && !x.blocked)
        ? '群内 AI'
        : '点名'
      : owner
        ? '发给主控'
        : '房间发言'
  const invalid =
    mode === 'message' &&
    mention.some((id) => id !== 'all' && !list.some((x) => x.id === id && !x.blocked))
  const canSend =
    (!!text.trim() || (mode === 'message' && !!files.count)) &&
    !files.busy &&
    !busy &&
    !invalid &&
    validPlan &&
    (!t.general || manager?.online)
  useEffect(() => {
    if (mode !== 'message') return
    if (text || mention.length || reply || files.count)
      drafts.set(t.id, {
        text,
        targets: mention,
        reply: reply?.seq,
        only,
        once,
        native,
        plan,
        assign,
        files: files.items,
      })
    else drafts.delete(t.id)
  }, [text, mention, mode, reply, only, once, native, plan, assign, files.items])
  useEffect(() => {
    if (!mention.some((id) => id.startsWith('share:'))) return
    const next = mention.map((id) =>
      id.startsWith('share:')
        ? (t.members.find((m) => !m.binding && !m.bot?.temporary && m.shareId === id.slice(6))?.id ?? id)
        : id,
    )
    if (next.some((id, i) => id !== mention[i])) select([...new Set(next)])
  }, [mention, t.members])
  useEffect(() => {
    if (starter) {
      write(starter)
      clearStarter()
      box.current?.focus()
    }
  }, [starter])
  useEffect(() => {
    if (mention.length && !show) box.current?.focus()
  }, [mention])
  useEffect(() => {
    if (!box.current) return
    box.current.style.height = 'auto'
    box.current.style.height = Math.min(196, Math.max(64, box.current.scrollHeight)) + 'px'
  }, [text, mode])
  function open() {
    toggle(true)
  }
  function revise(value: 'return' | 'revise') {
    toggle(false)
    setGoal(t.goal)
    write(t.criteria)
    setMode(value)
    box.current?.focus()
  }
  async function send() {
    if (!canSend) return
    const uploadIds = mode === 'message' && files.count ? await files.stage() : []
    if (!uploadIds) return
    if (
      await act({
        action: mode,
        ...(t.discussion
          ? {
              once: only ? [] : once.filter((id) => mention.includes(id)),
              discussionOnly: only,
              executor: canPlan && !multi ? plan || defaultActor.id : undefined,
              parallel: canPlan && multi ? tasks : undefined,
              nativePicks: Object.fromEntries(
                Object.entries(native).filter(([id, list]) => mention.includes(id) && list.length),
              ),
            }
          : {}),
        text: text.trim() ? text : '请查看所附文件',
        uploadIds: uploadIds.length ? uploadIds : undefined,
        replyTo: mode === 'message' ? reply?.seq : undefined,
        targets: mode === 'message' ? mention : [],
        goal,
        messageId: crypto.randomUUID(),
      })
    ) {
      write('')
      files.clear()
      setPlan('')
      setReply()
      setOnly(false)
      setOnce([])
      pickNative({})
      select([])
      setMode('message')
      drafts.delete(t.id)
      box.current?.focus()
    }
  }
  const hint = pending
    ? '输入目标，发送后启动任务…'
    : t.general
      ? '给大主管发消息，聊项目、查进度或安排工作…'
      : mode !== 'message'
        ? '填写新版本的完整验收条件…'
        : mention.length
          ? mention.includes('all')
            ? '通知本群所有人…'
            : '发给选中的 ' + mention.length + ' 位成员…'
          : t.moderator
            ? room.moderatorOnline
              ? '直接发消息由大总管选人，或输入 @ 自己选择…'
              : '总管离线，输入 @ 选择回复成员…'
            : t.discussion
              ? '发消息，输入 @ 选择 AI 或同事…'
              : '补充说明，或输入 @ 点名…'
  return (
    <footer className="chat-foot">
      {owner && t.state === 'review' && mode === 'message' && (
        <div className="accept">
          <Check />
          <strong>第 {t.revision} 版等待验收</strong>
          <button disabled={busy} onClick={() => revise('return')}>
            退回修改
          </button>
          <button
            disabled={busy || working}
            className="primary"
            onClick={() => act({ action: 'accept', artifacts: t.proposal?.artifacts })}
          >
            <Check />
            确认完成
          </button>
        </div>
      )}
      {pending && !owner ? (
        <small>等待发起人设置任务目标</small>
      ) : pending && t.members[0]?.action ? (
        <button className="primary" disabled={busy} onClick={() => act({ action: 'start_action' })}>
          运行登记动作 · {t.members[0].action.id}
        </button>
      ) : owner && t.members[0]?.agent === 'action' && mode === 'message' ? (
        <small>固定动作任务 · 在上方运行已登记的动作或改派主控</small>
      ) : (
        <div className="composer" {...(mode === 'message' ? files.receive : {})}>
          {mode !== 'message' && (
            <>
              <header>
                <strong>
                  {mode === 'return' ? '退回修改' : '调整目标'} · 第 {t.revision + 1} 版
                </strong>
                <button
                  className="plain"
                  onClick={() => {
                    setMode('message')
                    write('')
                    setGoal(t.goal)
                  }}
                >
                  <X />
                </button>
              </header>
              <input aria-label="任务目标" value={goal} onChange={(e) => setGoal(e.target.value)} />
            </>
          )}
          {mode === 'message' && reply && (
            <div className="quote-composer">
              <span>回复 {quoted ? memberName(quoted) : reply.actor}</span>
              <small>{reply.text}</small>
              <button className="plain" type="button" aria-label="取消引用" onClick={() => setReply()}>
                <X />
              </button>
            </div>
          )}
          {mode === 'message' && files.preview}
          {files.hasImage && mode === 'message' && (
            <small className="transfer-note">
              支持识图的客户端将收到原图。DeepSeek Harness 只接收附件信息，Z Code 取决于所用模型。
            </small>
          )}
          {mode === 'message' && <Chips list={list} selected={mention} select={select} />}
          <textarea
            ref={box}
            rows={2}
            value={text}
            aria-label="消息"
            placeholder={hint}
            onChange={(e) => {
              const value = e.target.value
              if (!t.general && mode === 'message' && /(^|\s)[@＠](所有人|all)\s*$/i.test(value)) {
                select(['all'])
                write(value.replace(/[@＠](所有人|all)\s*$/i, ''))
              } else if (
                !t.general &&
                !pending &&
                mode === 'message' &&
                /(^|\s)[@＠]$/.test(value) &&
                !(e.nativeEvent as InputEvent).isComposing
              ) {
                write(value.slice(0, -1))
                open()
              } else write(value)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void send()
              }
              if (
                (e.key === '@' || e.key === '＠') &&
                !t.general &&
                !pending &&
                mode === 'message' &&
                (!e.currentTarget.selectionStart || /\s/.test(text[e.currentTarget.selectionStart - 1]))
              ) {
                e.preventDefault()
                open()
              }
            }}
          />
          <div className="composer-tools">
            {!t.discussion && !t.general && mode === 'message' && mention.length > 1 && (
              <small className="task-coord">首位被点名的任务成员执行，其余成员只讨论。</small>
            )}
            {!t.discussion && mention.includes('all') && (
              <small className="task-coord">@所有人只讨论</small>
            )}
            {mode === 'message' && files.button}
            {t.general ? (
              <>
                <small>
                  <Brain />
                  {room.memories?.length ?? 0} 条记忆
                </small>
                {working && (
                  <button className="plain" onClick={() => act({ action: 'stop' })}>
                    <Square />
                    停止回复
                  </button>
                )}
              </>
            ) : pending ? (
              <small>发送后由主控开始执行</small>
            ) : mode === 'message' ? (
              <>
                <MentionPicker
                  list={list}
                  selected={mention}
                  select={select}
                  show={show}
                  toggle={toggle}
                  focus={() => box.current?.focus()}
                  defaultText={defaultText}
                  moderated={!!t.moderator}
                  discussion={!!t.discussion}
                  round={() => {
                    setOnce([])
                    setOnly(true)
                    select(list.filter((x) => x.group === '房间 AI' && !x.blocked).map((x) => x.id))
                    if (!text.trim())
                      write('请阅读同伴的最新回答，指出需要修正的地方，并总结目前的共识。')
                  }}
                />
                {t.discussion && (
                  <ChatAccess
                    home={home}
                    room={room}
                    act={act}
                    busy={busy}
                    selected={mention}
                    relevant={candidates}
                    executionPicker={
                      canPlan ? (
                        <select
                          aria-label="本条执行安排"
                          className="execution-picker"
                          value={plan}
                          onChange={(e) => setPlan(e.target.value)}
                        >
                          <option value="">自动 · {memberName(defaultActor)} 执行</option>
                          {candidates.map((m) => (
                            <option key={m.id} value={m.id}>
                              {memberName(m)} · {m.nodeName} 执行
                            </option>
                          ))}
                          <option value="parallel">并行分工</option>
                        </select>
                      ) : undefined
                    }
                    select={select}
                    {...{ once, setOnce, native, pickNative, only, setOnly }}
                  />
                )}
                {canPlan && multi && (
                  <div className="parallel-jobs">
                    <small>每位只执行自己的分工，同一工作区按顺序写入。</small>
                    {candidates.map((m) => (
                      <label key={m.id}>
                        <span>
                          {memberName(m)} · {m.nodeName}
                        </span>
                        <input
                          maxLength={4000}
                          placeholder="这位 AI 负责什么？"
                          value={assign[m.id] ?? ''}
                          onChange={(e) => edit({ ...assign, [m.id]: e.target.value })}
                        />
                      </label>
                    ))}
                    {!validPlan && <small>请为每位成员填写不同的分工。</small>}
                  </div>
                )}
                {!canPlan && plan && !validPlan && (
                  <button className="link" onClick={() => setPlan('')}>
                    成员权限变化，重新选择
                  </button>
                )}
                {!t.discussion && owner && (
                  <button className="plain" onClick={() => revise('revise')}>
                    <PenLine />
                    调整目标
                  </button>
                )}
              </>
            ) : (
              <small>提交后需要重新验收</small>
            )}
            <span className="enter-hint">Enter 发送 · Shift + Enter 换行</span>
            <button className="primary send" aria-label="发送" disabled={!canSend} onClick={send}>
              <ArrowUp />
            </button>
          </div>
        </div>
      )}
    </footer>
  )
}
