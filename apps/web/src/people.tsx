import { RecentPeople, Incoming, RecentAgents } from './invitations.tsx'
import { ChatRoster } from './chat-roster.tsx'
import { useState } from 'react'
import { Copy, UserPlus, UsersRound, X } from 'lucide-react'
import type { Room } from '../../../packages/protocol/index.ts'
import { targets, sameTarget, names, type Home, type Navigate, type Target } from './catalog.ts'

export function People({
  home,
  room,
  act,
  go,
}: {
  go: Navigate
  home: Home
  room: Room
  act: (a: object) => Promise<boolean>
}) {
  const { task: t, people = [] } = room
  const owner = home.owner === t.owner
  const [launch] = useState(() => sessionStorage.getItem('join:' + t.id))
  const [open, show] = useState(!!launch)
  const [ai, chooseAI] = useState(true)
  const [delegate, allow] = useState(false)
  if (launch) sessionStorage.removeItem('join:' + t.id)
  const [person, setPerson] = useState('')
  const [code, setCode] = useState('')
  const [scope, setScope] = useState<'room' | 'project'>('room')
  const [error, setError] = useState('')
  const [pick, select] = useState('')
  const [copied, copy] = useState(false)
  const [busy, lock] = useState(false)
  const options = targets(home).filter(
    (x) =>
      !x.blocked &&
      !x.botId &&
      x.agent !== 'action' &&
      !t.members.some(
        (m) =>
          !m.binding && m.workspaceId === x.workspaceId && m.nodeId === x.nodeId && m.agent === x.agent,
      ),
  )
  const key = (x: (typeof options)[number]) => [x.nodeId, x.workspaceId, x.agent].join('/')
  const chosen =
    options.find((x) => key(x) === pick) ||
    (!pick && launch ? options.find((x) => x.workspaceId === launch) : undefined)
  const live = t.state === 'working' || t.state === 'waiting' || t.state === 'review'
  const team = home.teams.find((g) => g.id === t.teamId)
  const add = t.discussion && live && (owner || !!team)
  const title = add ? '添加成员' : '协作成员'
  const peers =
    add && open
      ? targets(home, t.teamId).filter(
          (x) =>
            x.project === t.project &&
            !x.blocked &&
            x.agent !== 'action' &&
            !t.members.some((m) => !m.binding && sameTarget(x, m)),
        )
      : []
  async function join(x: Target) {
    lock(true)
    setError('')
    if (await act({ ...x, action: 'add_peer' })) show(false)
    else setError('未能添加成员，请检查设备和共享状态。')
    lock(false)
  }
  async function bring(x: Target) {
    if (await act({ ...x, action: 'bring', allowDelegate: delegate })) {
      select('')
      show(false)
      allow(false)
    }
  }
  async function request(data: object) {
    lock(true)
    setError('')
    const res = await fetch('/api/tasks/' + t.id + '/people', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
    const result = await res.json()
    lock(false)
    if (!res.ok) {
      setError(result.error)
      return
    }
    copy(false)
    setCode(result.code ?? '')
  }
  return (
    <>
      <button
        className={'plain people-button' + (add ? ' chat-add' : '')}
        title={title}
        aria-label={title}
        onClick={() => {
          chooseAI(true)
          setError('')
          show(true)
        }}
      >
        {add ? (
          <>
            <UserPlus />
            添加成员
          </>
        ) : (
          <>
            <UsersRound />
            {people.length + 1}
          </>
        )}
      </button>
      {open && (
        <div
          className="modal"
          onKeyDown={(e) => {
            if (e.key === 'Escape') show(false)
          }}
        >
          <div role="dialog" aria-label={title} className="people">
            <header>
              <h2>{title}</h2>
              <button className="plain" aria-label="关闭" onClick={() => show(false)}>
                <X />
              </button>
            </header>
            {add && (
              <div className="chat-add-tabs">
                <button aria-pressed={ai} onClick={() => chooseAI(true)}>
                  AI 成员
                </button>
                <button aria-pressed={!ai} onClick={() => chooseAI(false)}>
                  同事
                </button>
              </div>
            )}
            {add && ai ? (
              peers.length ? (
                <>
                  <p>
                    {t.awaitingFirstMessage
                      ? '点击成员加入群聊，发送首条消息后开始。'
                      : '点击邀请，AI 会根据近期讨论和项目记忆回复。'}
                  </p>
                  <ChatRoster
                    home={home}
                    teamId={t.teamId}
                    project={t.project}
                    list={peers}
                    busy={busy}
                    onChoose={join}
                  />
                </>
              ) : (
                <p>
                  当前项目没有其他可加入的 AI。
                  {team ? (
                    <button className="link" onClick={() => go('teams', { teamId: team.id })}>
                      查看团队共享
                    </button>
                  ) : (
                    <a href="#agents">查看我的智能体</a>
                  )}
                </p>
              )
            ) : team ? (
              <>
                <p>
                  「{team.name}」的 {team.people.length}{' '}
                  位成员都可以参加本群聊。邀请新同事会让对方加入整个团队。
                </p>
                {team.creator === home.owner && (
                  <RecentPeople
                    home={home}
                    target={team.id}
                    scope="team"
                    label={team.name}
                    members={team.people}
                  />
                )}
                <button className="link" onClick={() => go('teams', { teamId: team.id })}>
                  打开团队
                </button>
              </>
            ) : (
              <>
                <div className="people-row">
                  <b>{t.owner}</b>
                  <em>房主</em>
                </div>
                {people.map((p) => (
                  <div className="people-row" key={p.person}>
                    <b>{p.person}</b>
                    <em>{p.scope === 'project' ? '整个项目' : '仅本房间'}</em>
                    {owner && (
                      <button
                        className="plain danger"
                        disabled={busy}
                        onClick={() =>
                          confirm(
                            '移除 ' +
                              p.person +
                              ' 的' +
                              (p.scope === 'project' ? '整个项目' : '本房间') +
                              '权限并撤回其共享成员？',
                          ) && request({ ...p, action: 'remove' })
                        }
                      >
                        移除
                      </button>
                    )}
                  </div>
                ))}
                {owner && (
                  <section>
                    <h3>邀请同事</h3>
                    <div className="invite-person">
                      <input
                        placeholder="对方的账号名"
                        aria-label="受邀账号"
                        maxLength={64}
                        value={person}
                        onChange={(e) => {
                          setCode('')
                          setPerson(e.target.value)
                        }}
                      />
                      <select
                        aria-label="共享范围"
                        value={scope}
                        onChange={(e) => {
                          setScope(e.target.value === 'project' ? 'project' : 'room')
                          setCode('')
                        }}
                      >
                        <option value="room">仅本房间</option>
                        <option value="project">整个项目</option>
                      </select>
                    </div>
                    <small>
                      {scope === 'project'
                        ? '可访问此项目已有和未来的房间、附件，共同维护项目共享记忆。'
                        : '可查看本房间的历史、附件和参与讨论。'}{' '}
                      不授予其他设备的操作权。
                    </small>
                    {!code && (
                      <RecentPeople
                        home={home}
                        target={t.id}
                        scope={scope}
                        label={t.project}
                        members={people
                          .filter((x) => scope === 'room' || x.scope === 'project')
                          .map((x) => x.person)}
                      />
                    )}
                    {!code ? (
                      <button
                        className="primary"
                        disabled={!person.trim() || busy}
                        onClick={() => request({ person, scope })}
                      >
                        <UserPlus />
                        生成协作码
                      </button>
                    ) : (
                      <>
                        <p>请将协作码交给 {person}。在登录页或「加入协作」中使用，24 小时内一次有效。</p>
                        <button
                          className="copy-code"
                          onClick={async () => {
                            await navigator.clipboard.writeText(code)
                            copy(true)
                          }}
                        >
                          <code>{code}</code>
                          <Copy />
                        </button>
                        {copied && <small>已复制</small>}
                        <button
                          className="plain"
                          onClick={() => {
                            setCode('')
                            setPerson('')
                          }}
                        >
                          继续邀请
                        </button>
                      </>
                    )}
                  </section>
                )}
              </>
            )}
            {live && !team && (!add || ai) && (
              <details className="chat-bring" open={!add || !!launch}>
                <summary>{add ? '管理我的 AI 共享' : '带入我的 Agent'}</summary>
                <small>只在这个房间生效，可随时撤回。默认以平级成员加入。</small>
                {!t.discussion && (
                  <label className="grant">
                    <input
                      type="checkbox"
                      checked={delegate}
                      onChange={(e) => allow(e.target.checked)}
                    />
                    允许 {t.owner} 和本任务主控委派，使用本机完全访问配置
                  </label>
                )}
                {t.members
                  .filter(
                    (m) =>
                      (m.role === 'peer' || m.grant) &&
                      !m.binding &&
                      (m.sponsor ?? t.owner) === home.owner,
                  )
                  .map((m) => (
                    <div className="people-row" key={m.id}>
                      <strong>
                        {names[m.agent]} · {m.nodeName}
                      </strong>
                      {m.grant ? (
                        <em>已授权派工</em>
                      ) : (
                        <button
                          className="plain"
                          onClick={() => act({ action: 'offer', target: m.id, enabled: !m.offered })}
                        >
                          {m.offered ? '停止共享' : '开放提问'}
                        </button>
                      )}
                      {m.sponsor && (
                        <button
                          className="plain danger"
                          onClick={() => act({ action: 'withdraw', target: m.id })}
                        >
                          撤回
                        </button>
                      )}
                    </div>
                  ))}
                {!delegate && (
                  <RecentAgents
                    home={home}
                    project={t.project}
                    list={options}
                    busy={busy}
                    verb="带入讨论"
                    onChoose={(x) => void bring(x)}
                  />
                )}
                {!!options.length && (
                  <div className="invite-person">
                    <select
                      aria-label="我的平级成员"
                      value={chosen ? key(chosen) : ''}
                      onChange={(e) => select(e.target.value)}
                    >
                      <option value="">选择自己的执行机和工作区</option>
                      {options.map((x) => (
                        <option key={key(x)} value={key(x)}>
                          {names[x.agent]} · {x.nodeName} / {x.alias} ({x.project})
                        </option>
                      ))}
                    </select>
                    <button disabled={!chosen || busy} onClick={() => chosen && bring(chosen)}>
                      带入
                    </button>
                  </div>
                )}
              </details>
            )}
            {error && <p className="danger">{error}</p>}
          </div>
        </div>
      )}
    </>
  )
}
export function JoinPerson({ join, home }: { join: Navigate; home: Home }) {
  const items = (home.invitations ?? []).filter((x) => x.person === home.owner)
  const [open, show] = useState(false)
  const [code, set] = useState('')
  const [error, alert] = useState('')
  return (
    <>
      <button className="plain devices" onClick={() => show(true)}>
        <UserPlus />
        加入协作
        {items.length > 0 && (
          <span className="yk-count" aria-label={items.length + ' 条待处理邀请'}>
            {items.length}
          </span>
        )}
      </button>
      {open && (
        <div className="modal">
          <div className="people" role="dialog" aria-label="加入协作">
            <header>
              <h2>加入协作</h2>
              <button className="plain" onClick={() => show(false)}>
                <X />
              </button>
            </header>
            <Incoming items={items} go={join} close={() => show(false)} />
            <input
              aria-label="协作码"
              placeholder="粘贴对方发来的协作码"
              value={code}
              onChange={(e) => set(e.target.value)}
            />
            {error && <p className="danger">{error}</p>}
            <button
              className="primary"
              disabled={!code.trim()}
              onClick={async () => {
                const res = await fetch('/api/accept-invite', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ code }),
                })
                const result = await res.json()
                if (res.ok) {
                  set('')
                  alert('')
                  show(false)
                  join(result.id)
                } else alert(result.error)
              }}
            >
              加入
            </button>
          </div>
        </div>
      )}
    </>
  )
}
