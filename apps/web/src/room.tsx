import { Clarification } from './coordination.tsx'
import { RoomSkills } from './skills.tsx'
import { useState } from 'react'
import {
  Activity,
  ScanSearch,
  AtSign,
  Check,
  Clock3,
  UsersRound,
  RotateCcw,
  Square,
  X,
  ArrowUpRight,
  Lightbulb,
  GitBranch,
  NotebookPen,
  MessageSquarePlus,
  Settings2,
  Ellipsis,
} from 'lucide-react'
import { canAsk, type Task, type Room, type RoomEvent } from '../../../packages/protocol/index.ts'
import { Avatar, access, stages, Status } from './ui.tsx'
import {
  type Home,
  type Draft,
  type Act,
  type Navigate,
  names,
  memberName,
  managerOf,
  targetName,
} from './catalog.ts'
import { Plans } from './plans.tsx'
import { Learning } from './learning.tsx'
import { Timeline, FileCard } from './timeline.tsx'
import { toggleMention } from './mentions.tsx'
import { GroupHost } from './group-host.tsx'
import { Composer } from './composer.tsx'
import { FilePanel } from './file-panel.tsx'
import { People } from './people.tsx'
import { GrantedJobs } from './desktop.tsx'
import { RoomControls } from './controls.tsx'
import { ManagerPanel } from './manager.tsx'
import { api } from './ui.tsx'

function EligiblePeers({
  task,
  home,
  select,
}: {
  task: Task
  home: Home
  select: (id: string) => void
}) {
  const options =
    home.teams
      .find((x) => x.id === task.teamId)
      ?.targets.filter(
        (x) =>
          x.project === task.project &&
          !task.members.some((m) => !m.binding && !m.bot?.temporary && m.shareId === x.shareId),
      ) ?? []
  if (!options.length) return null
  return (
    <section className="eligible">
      <h4>
        同项目可邀请 <small>{options.length}</small>
      </h4>
      {options.map((x) => (
        <button
          className="person"
          key={x.shareId}
          disabled={!!x.blocked}
          onClick={() => select('share:' + x.shareId)}
        >
          <Avatar agent={x.agent} name={x.botName} />
          <div>
            <strong>{targetName(x)}</strong>
            <small>
              {x.owner} · {x.nodeName}
            </small>
            {x.blocked && <small>{x.blocked}</small>}
          </div>
          <AtSign />
        </button>
      ))}
      <small>点名并发送消息后加入房间。</small>
    </section>
  )
}
function Details({
  room,
  close,
  act,
  select,
  home,
}: {
  select: (id: string) => void
  home: Home
  room: Room
  close: () => void
  act: (a: object) => Promise<boolean>
}) {
  const { task: t, runs } = room
  const getName = (id: string) => memberName(t.members.find((m) => m.id === id)!)
  return (
    <aside className="details">
      <header>
        <h3>{t.discussion ? '讨论详情' : '任务详情'}</h3>
        <button aria-label="收起详情" onClick={close} className="plain">
          <X />
        </button>
      </header>
      {room.participants.length > 1 && (
        <section className="human-list">
          <h4>
            讨论用户 <small>{room.participants.length}</small>
          </h4>
          {room.participants.map((p) => (
            <div className="person" key={p}>
              <Avatar person={p} />
              <div>
                <strong>{p}</strong> {p === home.owner && <em>我</em>} {p === t.owner && <em>房主</em>}
              </div>
              {p !== home.owner && ['working', 'waiting', 'review'].includes(t.state) && (
                <button
                  aria-label={'点名用户 ' + p}
                  className="plain ping"
                  onClick={() => select('user:' + p)}
                >
                  <AtSign />
                </button>
              )}
            </div>
          ))}
        </section>
      )}
      <section>
        <h4>
          聊天成员 <small>{t.members.filter((m) => m.binding !== 'retired').length}</small>
        </h4>
        {t.members.map((m) => {
          const jobs = runs.filter((r) => r.memberId === m.id)
          const receipt = jobs.findLast((r) => r.access)?.access
          const last = jobs.at(-1)
          return (
            <div key={m.id} className="person">
              <Avatar m={m} />
              <div>
                <strong>{memberName(m)}</strong>{' '}
                <em>
                  {m.binding === 'retired'
                    ? '已退出'
                    : m.binding === 'joined'
                      ? '已有会话'
                      : m.bot?.temporary
                        ? '临时分身'
                        : m.role === 'lead'
                          ? '主控'
                          : m.role === 'peer'
                            ? '平级'
                            : '协作'}
                </em>
                <small>
                  {m.bot && names[m.agent] + ' · '}
                  {m.sponsor && m.sponsor + ' · '}
                  {m.nodeName} ·{' '}
                  {m.delivery === 'steer'
                    ? '可插话'
                    : m.delivery === 'pull'
                      ? '主动收件'
                      : m.delivery === 'action'
                        ? m.action?.id
                        : '逐轮接收'}
                </small>
                {m.bot && <small className="role-duty">{m.bot.duty}</small>}
                {t.discussion && !m.binding && (
                  <small className={m.chatGrant ? 'team-online' : ''}>
                    {m.chatGrant ? '本群执行 · 仅 ' + (m.sponsor ?? t.owner) + ' 可触发' : '默认纯讨论'}
                  </small>
                )}
                {m.nativeSkills?.map((sk) => (
                  <small key={sk.id}>{sk.label}</small>
                ))}
                <details className="runtime-info">
                  <summary>运行详情</summary>
                  <small title={JSON.stringify(receipt)}>
                    {m.delivery === 'pull'
                      ? '遵循原会话权限'
                      : m.delivery === 'action'
                        ? '动作版本 ' + m.action?.version
                        : receipt
                          ? access[receipt.verification]
                          : '等待权限回执'}
                  </small>
                  {m.offered && <small>已向房间开放提问</small>}
                  {m.binding === 'joined' && (t.owner === home.owner || m.sponsor === home.owner) && (
                    <button className="link" onClick={() => act({ action: 'detach', target: m.id })}>
                      解除绑定
                    </button>
                  )}
                  {last?.work && (
                    <small>
                      {
                        { worktree: '独立工作树', current: '当前目录', patch: '补丁副本' }[
                          last.work.mode
                        ]
                      }{' '}
                      · {last.work.base.slice(0, 9)} {last.work.dirty ? '有本地修改' : ''}
                    </small>
                  )}
                  {last && <small className={last.stage}>{stages[last.stage]}</small>}
                </details>
                {!m.binding &&
                  m.bot?.temporary &&
                  m.role === 'worker' &&
                  home.owner === t.owner &&
                  t.assignments.some((a) => a.memberId === m.id && !a.result) && (
                    <button
                      className="link danger"
                      onClick={() => act({ action: 'stop_fork', target: m.id })}
                    >
                      停止分身
                    </button>
                  )}
              </div>
              {!m.binding &&
                m.agent !== 'action' &&
                !['done', 'cancelled', 'stopping'].includes(t.state) &&
                (!t.awaitingFirstMessage || t.discussion) &&
                canAsk(t, m, home.owner) && (
                  <button
                    className="plain ping"
                    title={'点名 ' + memberName(m)}
                    aria-label={'点名 ' + memberName(m)}
                    onClick={() => select(m.id)}
                  >
                    <AtSign />
                  </button>
                )}
            </div>
          )
        })}
      </section>
      {t.teamId && t.discussion && !['done', 'stopping', 'cancelled'].includes(t.state) && (
        <EligiblePeers task={t} home={home} select={select} />
      )}
      {!t.discussion && (
        <section>
          <h4>
            验收条件 <em>v{t.revision}</em>
          </h4>
          <p>{t.criteria || '按任务目标验收'}</p>
        </section>
      )}
      {room.projectAccess && (
        <section>
          <h4>
            项目共享记忆 <small>{room.knowledge?.filter((n) => !n.workspaceId).length}</small>
          </h4>
          {room.knowledge
            ?.filter((n) => !n.workspaceId)
            .slice(0, 4)
            .map((n) => (
              <details key={n.version}>
                <summary>{n.label}</summary>
                <p>{n.value}</p>
              </details>
            ))}
          {!room.knowledge?.some((n) => !n.workspaceId) && (
            <small>点击消息旁的书本图标，保存共同结论。</small>
          )}
        </section>
      )}
      {t.assignments.length > 0 && (
        <section>
          <h4>分工</h4>
          {t.assignments.map((x) => (
            <details key={x.id}>
              <summary>
                {x.result ? <Check /> : <Clock3 />} {getName(x.memberId)} · v{x.revision}
              </summary>
              <p>{x.goal}</p>
              <p>{x.result}</p>
            </details>
          ))}
        </section>
      )}
      {!t.discussion && (
        <section>
          <h4>
            交付物 <small>{t.artifacts.length}</small>
          </h4>
          {t.artifacts.length ? (
            t.artifacts
              .slice()
              .reverse()
              .map((f) => <FileCard key={f.id} id={t.id} file={f} />)
          ) : (
            <small>已发布的附件将显示在这里</small>
          )}
        </section>
      )}
      <section>
        <h4>
          运行记录 <small>{runs.length}</small>
        </h4>
        {runs
          .slice()
          .reverse()
          .map((r) => (
            <details key={r.id}>
              <summary>
                <Activity /> {getName(r.memberId)} · {stages[r.stage]}
              </summary>
              <small>
                v{r.revision} · {r.id}
              </small>
              {r.work && (
                <small>
                  {{ worktree: '独立工作树', current: '当前目录', patch: '补丁副本' }[r.work.mode]} ·{' '}
                  {r.work.base}
                </small>
              )}
              {r.execution && (
                <small>
                  由 {r.execution.by} 授权 · {r.execution.scope === 'once' ? '仅本次执行' : '本群执行'}
                </small>
              )}
              {!!r.nativeSkills?.length && (
                <small>原生技能 · {r.nativeSkills.map((sk) => sk.label).join('、')}</small>
              )}
              <p>{r.reason}</p>
              {r.access && (
                <small>
                  {[r.access.source, r.access.nativeMode, r.access.approvalPolicy]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              )}
            </details>
          ))}
      </section>
    </aside>
  )
}

function Welcome({ home, fill }: { home: Home; fill: (s: string) => void }) {
  const online = managerOf(home)?.online
  return (
    <div className="chat-welcome">
      <img src="/yakumo-mark.svg" alt="yakumo" width="78" height="78" />
      <h1>{online ? '想和团队聊点什么？' : '先和智能体打个招呼'}</h1>
      <p>
        {online
          ? '我是大主管，可以帮你找合适的智能体，跟进讨论和任务。'
          : '可以选择同事已共享的智能体，或先绑定自己的电脑。'}
      </p>
      <div>
        <a href="#discuss">
          <MessageSquarePlus />
          新对话
        </a>
        {online ? (
          <>
            <button onClick={() => fill('列出当前团队可用的智能体、主机和擅长的工作。')}>
              <Lightbulb />
              帮我找人
            </button>
            <button onClick={() => fill('汇总最近项目的进度和需要我决定的事项。')}>
              <GitBranch />
              跟进项目
            </button>
            <button onClick={() => fill('请记住我的偏好，先给结论，再列出需要我做的决定。')}>
              <NotebookPen />
              记住偏好
            </button>
          </>
        ) : (
          <a href="#teams">
            <UsersRound />
            打开团队
          </a>
        )}
      </div>
    </div>
  )
}
export function RoomView({
  go,
  home,
  room,
  note,
  busy,
  act,
  details,
  close,
  drafts,
}: {
  go: Navigate
  drafts: Map<string, Draft>
  home: Home
  room: Room
  note: (t: string) => void
  busy: boolean
  act: Act
  details: boolean
  close: () => void
}) {
  const { task: t } = room,
    owner = home.owner === t.owner
  const [mention, setMention] = useState<string[]>(drafts.get(t.id)?.targets ?? [])
  const [starter, fill] = useState('')
  const [reply, setReply] = useState<RoomEvent | undefined>(() =>
    room.events.find((e) => e.seq === drafts.get(t.id)?.reply),
  )
  function convert(e: RoomEvent, kind: 'new' | 'review') {
    go(kind, {
      teamId: t.teamId ?? '',
      project: t.general ? undefined : t.project,
      message: {
        taskId: t.id,
        seq: e.seq,
        text: e.text,
        attachments: (e.editOf ? room.events.find((x) => x.seq === e.editOf) : e)?.attachments?.map(
          (id) => t.artifacts.find((f) => f.id === id)!.name,
        ),
      },
    })
  }
  const [tools, show] = useState(false)
  const open = !['done', 'stopping', 'cancelled'].includes(t.state)
  const working = room.runs.some((x) => ['received', 'pending', 'accepted', 'queued'].includes(x.stage))
  const members = t.members.filter((x) => x.binding !== 'retired')
  const canManage = owner || !!t.teamId
  function pick(id: string) {
    setMention((ids) => toggleMention(ids, id))
    if (innerWidth <= 1100) close()
  }
  return (
    <>
      <main className={'room' + (t.general ? ' general' : t.discussion ? ' chat-room' : '')}>
        {t.general ? (
          <div className="room-strip supervisor-strip">
            <span>仅自己可见</span>
            <Plans home={home} go={go} />
            <RoomSkills act={act} home={home} task={t} />
            <button
              className="plain"
              disabled={working}
              onClick={() => act({ action: 'clear_context' })}
            >
              <RotateCcw />
              新话题
            </button>
          </div>
        ) : (
          <>
            <div className="room-strip">
              <div className="member-strip">
                {members.map((m) => (
                  <button
                    key={m.id}
                    title={[memberName(m), m.sponsor, m.nodeName].filter(Boolean).join(' · ')}
                    disabled={
                      !open ||
                      (t.awaitingFirstMessage && !t.discussion) ||
                      m.agent === 'action' ||
                      !canAsk(t, m, home.owner)
                    }
                    className={'member-pill' + (mention.includes(m.id) ? ' addressed-pill' : '')}
                    onClick={() => pick(m.id)}
                  >
                    <Avatar m={m} />
                    <span>
                      {memberName(m)}
                      {t.teamId ? ' · ' + m.sponsor : ''}
                    </span>
                  </button>
                ))}
              </div>
              <div className="room-buttons">
                {open && !t.discussion && <RoomSkills act={act} home={home} task={t} />}
                {!t.awaitingFirstMessage && !t.discussion && (owner || t.teamId) && (
                  <a
                    className="plain review-this"
                    title="交叉评审"
                    aria-label="交叉评审这个任务"
                    href={'#review/' + t.id}
                  >
                    <ScanSearch />
                  </a>
                )}
                <FilePanel room={room} home={home} />
                {t.teamId && !(t.discussion && open) ? (
                  <a
                    className="plain team-icon"
                    aria-label="打开团队"
                    title={home.teams.find((x) => x.id === t.teamId)?.name}
                    href="#teams"
                  >
                    <UsersRound />
                  </a>
                ) : (
                  <People home={home} room={room} act={act} go={go} />
                )}
                {open && (canManage || (t.discussion && (!!t.skills?.length || !!t.moderator))) && (
                  <button
                    className={'plain show-tools' + (tools ? ' on' : '')}
                    onClick={() => show(!tools)}
                    title={t.discussion ? '更多群聊操作' : '任务操作'}
                    aria-label={t.discussion ? '更多群聊操作' : '任务操作'}
                    aria-expanded={tools}
                  >
                    {t.discussion ? (
                      <Ellipsis />
                    ) : (
                      <>
                        <Settings2 />
                        <span>任务操作</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
            {open && owner && <GrantedJobs room={room} act={act} />}
            {open && tools && (
              <div className="room-tools">
                {t.discussion && (
                  <>
                    <RoomSkills act={act} home={home} task={t} />
                    <GroupHost home={home} room={room} act={act} busy={busy} />
                  </>
                )}
                {canManage && (
                  <RoomControls
                    home={home}
                    task={t}
                    act={act}
                    invite={async (data) =>
                      (await api<{ code: string }>('/tasks/' + t.id + '/invite', data)).code
                    }
                  />
                )}
                {owner &&
                  (t.discussion && !working ? (
                    <button className="plain" onClick={() => act({ action: 'end' })}>
                      <Check />
                      结束讨论
                    </button>
                  ) : (
                    <button
                      className="plain danger"
                      onClick={() =>
                        confirm(
                          t.discussion
                            ? '结束讨论并停止所有成员的运行？'
                            : '取消任务并停止所有成员的运行？',
                        ) && act({ action: 'cancel' })
                      }
                    >
                      <Square />
                      {t.discussion ? '停止并结束讨论' : '取消任务'}
                    </button>
                  ))}
              </div>
            )}
          </>
        )}
        {t.state === 'done' && <Learning home={home} taskId={t.id} />}
        {t.general && !room.events.length ? (
          <Welcome home={home} fill={fill} />
        ) : (
          <Timeline
            room={room}
            note={note}
            home={home}
            act={act}
            onReply={setReply}
            onConvert={convert}
          />
        )}
        {open && t.spec?.pending ? (
          owner ? (
            <Clarification
              key={t.spec.pending.id}
              question={t.spec.pending}
              busy={busy}
              answer={(answer) =>
                void act({ action: 'clarify', questionId: t.spec!.pending!.id, answer })
              }
            />
          ) : (
            <div className="thread-closed">等待发起人澄清目标</div>
          )
        ) : open ? (
          <Composer
            {...{ home, room, act, busy, mention, starter, drafts, reply, setReply }}
            select={setMention}
            clearStarter={() => fill('')}
          />
        ) : (
          <div className="thread-closed">
            <Status state={t.state} />
            <a href={t.discussion ? '#discuss' : '#new'}>
              {t.discussion ? '开始新对话' : '新建任务'} <ArrowUpRight />
            </a>
          </div>
        )}
      </main>
      {details && <button aria-label="收起侧栏" className="details-shade" onClick={close} />}
      {details &&
        (t.general ? (
          <ManagerPanel home={home} memories={room.memories ?? []} act={act} close={close} />
        ) : (
          <Details {...{ room, act, close, home }} select={pick} />
        ))}
    </>
  )
}
