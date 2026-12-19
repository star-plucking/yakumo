import { useState } from 'react'
import { Check, Clock3, ShieldCheck, X, CircleStop, LockKeyhole, Cpu, ChevronDown } from 'lucide-react'
import { terminal, type Room, type Member } from '../../../packages/protocol/index.ts'
import { type Home, type Act, memberName } from './catalog.ts'
import { Avatar } from './ui.tsx'
import { NativeOptions, type Picks } from './native-skills.tsx'

type AccessProps = {
  home: Home
  room: Room
  act: Act
  busy: boolean
  relevant: Member[]
  executionPicker?: React.ReactNode
  selected: string[]
  select: (ids: string[]) => void
  once: string[]
  setOnce: (ids: string[]) => void
  native: Picks
  pickNative: (value: Picks) => void
  only: boolean
  setOnly: (v: boolean) => void
}
export function ChatAccess({
  home,
  room,
  executionPicker,
  relevant,
  act,
  busy,
  selected,
  select,
  once,
  setOnce,
  native,
  pickNative,
  only,
  setOnly,
}: AccessProps) {
  const { task: t } = room
  const [open, show] = useState(false)
  const [current, choose] = useState('')
  const members = t.members.filter((m) => m.role === 'peer' && !m.binding && m.agent !== 'action')
  if (!members.length) return null
  const mine = (m: Member) => (m.sponsor ?? t.owner) === home.owner
  const byId = (id: string) => members.find((m) => m.id === id)
  const named = members.filter((m) => selected.includes(m.id))
  const first = named[0] ?? members.find(mine) ?? members[0]
  const active = byId(current) ?? first
  const running = (m: Member) =>
    room.runs.some(
      (r) => r.memberId === m.id && r.execution && !terminal(r.stage) && r.stage !== 'unknown',
    )
  const execute = members.filter((m) => mine(m) && m.chatGrant)
  const one = selected.includes(active.id) && once.includes(active.id)
  const owned = mine(active)
  const d = home.devices.find((d) => d.id === active.nodeId)
  const target = t.teamId
    ? home.teams.find((g) => g.id === t.teamId)?.targets.find((x) => x.shareId === active.shareId)
    : undefined
  const hasAccess = !!active.chatGrant
  const disabled = !owned
    ? '仅 ' + (active.sponsor ?? t.owner) + ' 可授权这台电脑'
    : !d?.online || d.paused
      ? '请先让该电脑上线并恢复接单'
      : !d.chatPermissions
        ? '请更新执行机助手'
        : t.teamId && target?.mode !== 'work'
          ? '团队只开放了交流，需先允许派工'
          : (target?.blocked ?? '')
  const available =
    target?.nativeSkills ??
    (owned ? d?.nativeSkills?.filter((x) => x.workspaceId === active.workspaceId) : undefined)
  const n = selected.reduce((sum, id) => sum + (native[id]?.length ?? 0), 0)
  function point() {
    if (!selected.includes(active.id)) select([...selected.filter((x) => x !== 'all'), active.id])
  }
  function begin(id: string) {
    choose(id)
    show(true)
  }
  async function setRoom(enabled: boolean | 'default') {
    if (await act({ action: 'chat_permission', target: active.id, enabled })) {
      setOnce(once.filter((id) => id !== active.id))
      if (enabled) setOnly(false)
    }
  }
  return (
    <>
      <button
        type="button"
        aria-label="权限与原生技能"
        title="权限与原生技能"
        className={'plain access-entry' + (execute.length || once.length || n ? ' on' : '')}
        onClick={() => begin(first.id)}
      >
        <ShieldCheck />
        权限与技能{(!!once.length || !!execute.length) && <i />}
      </button>
      {(!!relevant.length || n > 0 || only) && (
        <div className="chat-authorization">
          {!!relevant.length && (
            <label>
              <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />
              本条只讨论
            </label>
          )}
          {only && !relevant.length && <span>本条只讨论</span>}
          {!only && executionPicker}
          {!only && !executionPicker && relevant.length > 1 && (
            <span>{t.moderator ? '总管选 1 位执行' : '仅 1 位执行'} · 其余只讨论</span>
          )}
          {!only && !executionPicker && relevant.length === 1 && (
            <button type="button" className="link" onClick={() => begin(relevant[0].id)}>
              <ShieldCheck />
              {memberName(relevant[0])} ·{' '}
              {once.includes(relevant[0].id)
                ? '仅本条执行'
                : !selected.length && t.moderator
                  ? '总管选中时可执行'
                  : relevant[0].chatGrant?.inherited
                    ? '最高权限'
                    : '本群执行'}
            </button>
          )}
          {n > 0 && (
            <button
              type="button"
              className="link"
              onClick={() => begin(selected.find((id) => native[id]?.length)!)}
            >
              <Cpu />
              {n} 项原生技能
            </button>
          )}
        </div>
      )}
      {open && (
        <div
          className="modal"
          onKeyDown={(e) => {
            if (e.key === 'Escape') show(false)
          }}
        >
          <div className="access-panel" role="dialog" aria-label="权限与原生技能">
            <header>
              <div>
                <h2>权限与原生技能</h2>
                <small>{t.project} · 仅当前群聊</small>
              </div>
              <button autoFocus className="plain" aria-label="关闭权限设置" onClick={() => show(false)}>
                <X />
              </button>
            </header>
            <div className="permission-members">
              {members.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={active.id === m.id}
                  onClick={() => choose(m.id)}
                >
                  <Avatar m={m} />
                  <div>
                    <strong>{memberName(m)}</strong>
                    <small>
                      {m.sponsor ?? t.owner} · {m.nodeName}
                    </small>
                  </div>
                  <span>
                    {running(m)
                      ? '执行中'
                      : m.chatGrant
                        ? m.chatGrant.inherited
                          ? '最高权限'
                          : '本群授权'
                        : once.includes(m.id)
                          ? '仅本条'
                          : '纯讨论'}
                  </span>
                </button>
              ))}
            </div>
            <section>
              <h3>
                <ShieldCheck />
                {memberName(active)} · 执行权限
              </h3>
              <p>
                {hasAccess
                  ? active.chatGrant?.inherited
                    ? '沿用账号的最高权限。'
                    : '已在本群授权。'
                  : '当前默认只讨论。'}
                执行时 AI 可运行命令、启动应用和修改文件。只有电脑主人发来的消息可以触发。
              </p>
              {disabled && (
                <small className="permission-hint">
                  <LockKeyhole />
                  {disabled}
                </small>
              )}
              {owned && (
                <div className="permission-actions">
                  {!hasAccess && (
                    <button
                      type="button"
                      disabled={busy || !!disabled}
                      aria-pressed={one}
                      onClick={() => {
                        if (!one) {
                          point()
                          setOnly(false)
                        }
                        setOnce(one ? once.filter((id) => id !== active.id) : [...once, active.id])
                      }}
                    >
                      {one ? <Check /> : <Clock3 />}
                      {one ? '取消本次授权' : '仅允许本次'}
                    </button>
                  )}
                  {!hasAccess && !running(active) && !home.defaultExecution && (
                    <button type="button" disabled={busy || !!disabled} onClick={() => setRoom(true)}>
                      <ShieldCheck />
                      允许本群执行
                    </button>
                  )}
                  {(hasAccess || running(active)) && (
                    <button
                      type="button"
                      disabled={busy}
                      className="danger"
                      onClick={() => setRoom(false)}
                    >
                      <CircleStop />
                      {running(active) ? '撤销并停止' : '撤销本群授权'}
                    </button>
                  )}
                  {!hasAccess && home.defaultExecution && (
                    <button
                      type="button"
                      disabled={busy || !!disabled}
                      onClick={() => setRoom('default')}
                    >
                      恢复账号默认
                    </button>
                  )}
                </div>
              )}
              <small>
                {one
                  ? '已点名这位 AI，仅下一条发出的消息有效。'
                  : '授权后，你点名或大总管选中时可执行。@所有人和 AI 互相追问只讨论。'}
              </small>
            </section>
            <section>
              <h3>
                <Cpu />
                {active.nodeName} · 原生技能 <small>{available?.length ?? 0} 项</small>
              </h3>
              {available?.length ? (
                <>
                  <NativeOptions
                    key={active.id}
                    items={available}
                    value={native[active.id] ?? []}
                    change={(ids) => {
                      if (ids.length) point()
                      pickNative({ ...native, [active.id]: ids })
                    }}
                  />
                  <small>勾选后自动点名，仅用于本条消息。纯讨论只参考技能说明。</small>
                </>
              ) : (
                <small>
                  该智能体尚未上报技能。
                  <a href="#skills" target="_blank" rel="noopener">
                    查看技能库
                  </a>
                </small>
              )}
            </section>
            {t.moderator && (
              <details className="access-examples">
                <summary>
                  用大总管管理权限
                  <ChevronDown />
                </summary>
                <p>发送完整指令。同名时写明主机，例如「开发机的 Codex」。</p>
                <code>大总管，授权 {memberName(active)} 本群执行</code>
                <code>大总管，仅本次允许 {memberName(active)}：检查已安装的工具</code>
                <code>大总管，收回 {memberName(active)} 的权限</code>
                <code>大总管，查看权限</code>
              </details>
            )}
            <footer>
              <small>持续授权与撤销即时生效</small>
              <button className="primary" disabled={busy} onClick={() => show(false)}>
                完成
              </button>
            </footer>
          </div>
        </div>
      )}
    </>
  )
}
