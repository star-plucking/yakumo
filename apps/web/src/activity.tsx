import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Activity as Wave,
  Clock3,
  Cpu,
  ListChecks,
  FilePenLine,
  FileSearch,
  Terminal,
  Paperclip,
  Search,
  Blocks,
  GitPullRequest,
  X,
  Check,
  CircleAlert,
  LoaderCircle,
  ChevronDown,
} from 'lucide-react'
import { terminal, type Room, type Run, type Member } from '../../../packages/protocol/index.ts'
import { activityHistory, type Operation, type Quota } from '../../../packages/protocol/activity.ts'
import { memberName, names, type Home } from './catalog.ts'
import { api, Avatar, stages } from './ui.tsx'
import './activity.css'

const operations: Record<Operation, [string, typeof Wave]> = {
  read: ['读取文件', FileSearch],
  write: ['修改文件', FilePenLine],
  command: ['执行命令', Terminal],
  search: ['检索', Search],
  tool: ['调用工具', Blocks],
  attach: ['接收附件', Paperclip],
  snapshot: ['查阅快照', FileSearch],
  patch: ['应用补丁副本', GitPullRequest],
}
const busy = (r: Run) => !terminal(r.stage) && r.stage !== 'unknown'
const format = (n: number) => n.toLocaleString('zh-CN')
const clock = (n: number) =>
  new Date(n).toLocaleTimeString('zh-CN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
function elapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return s + ' 秒'
  return (
    (s >= 3600 ? Math.floor(s / 3600) + ' 小时 ' : '') +
    Math.floor((s / 60) % 60) +
    ' 分 ' +
    (s % 60) +
    ' 秒'
  )
}

function RunCard({
  run,
  member,
  now,
  expanded,
}: {
  run: Run
  member: Member
  now: number
  expanded: boolean
}) {
  const a = run.activity
  const live = busy(run)
  const steps = a?.steps ?? []
  const newest = steps.findLast((x) => x.state === 'running') ?? steps.at(-1)
  const tokens = a?.tokens
  const start = a?.queuedAt
  const end = a?.finishedAt ?? (live ? now : undefined)
  const [open, show] = useState(expanded)
  const state = live && run.stage === 'accepted' ? '运行中' : stages[run.stage]
  return (
    <section className="sc-run" data-stage={run.stage}>
      <button className="sc-run-head" type="button" aria-expanded={open} onClick={() => show(!open)}>
        <Avatar m={member} />
        <span className="sc-run-title">
          <span>
            <strong>{memberName(member)}</strong>
            <span className="sc-run-state">{state}</span>
          </span>
          <small>
            {[
              member.sponsor,
              member.nodeName,
              a?.round ? '第 ' + a.round + ' 轮' : 'v' + run.revision,
              run.execution ? '授权执行' : undefined,
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
        </span>
        <span className="sc-run-cost">
          <strong>{start && end ? elapsed(end - start) : '—'}</strong>
          <small>{tokens ? format(tokens.total) + ' Token' : '用量未上报'}</small>
        </span>
        <ChevronDown />
      </button>
      {!open && newest && (
        <div className="sc-run-latest">
          {operations[newest.kind][0]} {newest.target}
        </div>
      )}
      {open && (
        <div className="sc-run-body">
          <div className="sc-run-info">
            {a?.queuedAt && (
              <span>
                {new Date(a.queuedAt).toLocaleDateString('zh-CN')} {clock(a.queuedAt)} 排队
              </span>
            )}
            {a?.startedAt && <span>{clock(a.startedAt)} 已接收</span>}
            {a?.finishedAt && (
              <span>
                {clock(a.finishedAt)} {state}
              </span>
            )}
            {run.work && (
              <span>
                {{ current: '当前目录', worktree: '独立工作树', patch: '补丁副本' }[run.work.mode]}{' '}
                {run.work.base.slice(0, 9)}
              </span>
            )}
            {run.exitCode !== undefined && <span>退出码 {run.exitCode}</span>}
            {run.nativeSkills?.map((x) => (
              <span key={x.id}>{x.label}</span>
            ))}
          </div>
          {tokens && (
            <div className="sc-meter">
              <span>输入 {format(tokens.input)}</span>
              <span>输出 {format(tokens.output)}</span>
              <span>合计 {format(tokens.total)} Token</span>
            </div>
          )}
          {a?.context && (
            <div className="sc-context">
              <span>
                上下文占用 {format(a.context.used)} / {format(a.context.size)}
              </span>
              <progress value={a.context.used} max={a.context.size} />
            </div>
          )}
          {steps.length ? (
            <ol className="sc-run-items">
              {[...steps].reverse().map((step) => {
                const [label, Icon] = operations[step.kind]
                const running = step.state === 'running' && live
                const Status = running ? LoaderCircle : step.state === 'done' ? Check : CircleAlert
                const status = running
                  ? '正在执行'
                  : step.state === 'done'
                    ? '已完成'
                    : step.state === 'failed'
                      ? '失败'
                      : '未收到完成回执'
                return (
                  <li
                    key={step.id}
                    data-result={running ? 'running' : step.state === 'running' ? 'unknown' : step.state}
                  >
                    <time>{clock(step.at)}</time>
                    <Icon />
                    <span>
                      {label} {step.target && <code>{step.target}</code>}
                    </span>
                    <span title={status} aria-label={status}>
                      <Status />
                    </span>
                  </li>
                )
              })}
            </ol>
          ) : (
            <p className="sc-activity-note">
              {live ? '等待客户端回传操作明细。' : '本次未上报操作明细。'}
            </p>
          )}
          {!!a?.omitted && <small>保留最近 80 条操作，已省略较早的 {a.omitted} 条。</small>}
          <small className="sc-run-id">运行 ID · {run.id}</small>
        </div>
      )}
    </section>
  )
}

function QuotaPanel({ home }: { home: Home }) {
  const devices = home.devices.filter(
    (d) =>
      d.enabled &&
      d.online &&
      d.chatFiles &&
      d.runtimes.some((r) => r.kind === 'codex' || r.kind === 'antigravity'),
  )
  const [selected, select] = useState('')
  const [reading, read] = useState(false)
  const [data, save] = useState<{ id: string; quotas: Quota[]; time: number }>()
  const [error, showError] = useState('')
  if (!devices.length) return null
  const device = devices.find((d) => d.id === selected) ?? devices[0]
  async function load() {
    read(true)
    showError('')
    save(undefined)
    try {
      const result = await api<{ quotas: Quota[] }>('/devices/' + device.id + '/quota', {})
      save({ id: device.id, quotas: result.quotas, time: Date.now() })
    } catch (e) {
      showError((e as Error).message)
    } finally {
      read(false)
    }
  }
  return (
    <details className="sc-quota">
      <summary>我的模型额度</summary>
      <div>
        <select
          aria-label="查询额度的主机"
          value={device.id}
          disabled={reading}
          onChange={(e) => {
            select(e.target.value)
            showError('')
          }}
        >
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        <button type="button" onClick={load} disabled={reading}>
          {reading ? '正在查询…' : '查询剩余额度'}
        </button>
      </div>
      {error && <small>{error}</small>}
      {data?.id === device.id &&
        device.runtimes
          .filter((r) => r.kind === 'codex' || r.kind === 'antigravity')
          .map((r) => {
            const rows = data.quotas.filter((q) => q.agent === r.kind)
            if (!rows.length) return <small key={r.kind}>{names[r.kind]} 暂无额度数据</small>
            return rows.map((q, i) => (
              <div className="sc-quota-row" key={q.agent + i}>
                <span>
                  {q.group === 'gemini'
                    ? 'Antigravity · Gemini'
                    : q.group === 'other'
                      ? 'Antigravity · Claude / GPT'
                      : 'Codex'}{' '}
                  ·{' '}
                  {q.minutes === 10080
                    ? '每周'
                    : q.minutes === 300
                      ? '5 小时'
                      : q.minutes
                        ? q.minutes + ' 分钟'
                        : '当前额度'}
                </span>
                <strong>剩余 {q.remaining}%</strong>
                {q.resetAt && (
                  <small>
                    {new Date(q.resetAt).toLocaleString('zh-CN', {
                      month: 'numeric',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}{' '}
                    重置
                  </small>
                )}
              </div>
            ))
          })}
      <small>
        {data?.id === device.id && clock(data.time) + ' · '}只查询本人在线设备的 Codex、Antigravity
        已提供的数据。
      </small>
    </details>
  )
}

function ActivityPanel({ room, home, close }: { room: Room; home: Home; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [view, setView] = useState('全部')
  const [who, setWho] = useState('')
  const [now, tick] = useState(() => Date.now())
  const members = new Map(room.task.members.map((m) => [m.id, m]))
  const history = useMemo(() => activityHistory(room.runs, room.events), [room.runs, room.events])
  const runs = history.filter((r) => !r.activity?.stop && members.has(r.memberId))
  const live = runs.filter(busy).length
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [!!live])
  const counted = runs.filter((r) => r.activity?.tokens)
  const total = counted.reduce((n, r) => n + r.activity!.tokens!.total, 0)
  const shown = runs
    .filter(
      (r) =>
        (!who || r.memberId === who) &&
        (view === '全部' ||
          (view === '进行中' ? busy(r) : r.stage === 'failed' || r.stage === 'unknown')),
    )
    .reverse()
    .sort((a, b) => Number(busy(b)) - Number(busy(a)))
  return createPortal(
    <dialog
      ref={ref}
      className="sc-activity"
      aria-label="实时执行面板"
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="sc-activity-inner">
        <header>
          <div>
            <h2>执行面板</h2>
            <small>{room.task.general ? '大主管' : room.task.project} · 当前会话</small>
          </div>
          <button className="plain" aria-label="关闭执行面板" onClick={close}>
            <X />
          </button>
        </header>
        <div className="sc-activity-stats">
          <div>
            <span>
              <Wave />
              进行中
            </span>
            <strong>{live}</strong>
          </div>
          <div>
            <span>
              <ListChecks />
              运行次数
            </span>
            <strong>{runs.length}</strong>
          </div>
          <div>
            <span>
              <Cpu />
              已上报 Token
            </span>
            <strong>{counted.length ? format(total) : '—'}</strong>
          </div>
        </div>
        <p className="sc-activity-note">
          {counted.length} / {runs.length} 次运行上报用量。耗时含排队。命令仅显示程序及常用子命令。
        </p>
        <QuotaPanel home={home} />
        <div className="sc-activity-scope">
          <div>
            {['全部', '进行中', '异常'].map((v) => (
              <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>
                {v}
              </button>
            ))}
          </div>
          <select aria-label="按执行成员筛选" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">全部成员</option>
            {[...members.values()]
              .filter((m) => runs.some((r) => r.memberId === m.id))
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {[memberName(m), m.sponsor, m.nodeName].filter(Boolean).join(' · ')}
                </option>
              ))}
          </select>
        </div>
        <div className="sc-activity-list">
          {shown.length ? (
            shown.map((run, i) => (
              <RunCard
                run={run}
                member={members.get(run.memberId)!}
                key={run.id}
                now={now}
                expanded={busy(run) || i === 0}
              />
            ))
          ) : (
            <div className="sc-activity-empty">
              <Clock3 />
              {runs.length ? '当前筛选下没有运行记录' : '暂时没有运行记录'}
            </div>
          )}
        </div>
      </div>
    </dialog>,
    document.body,
  )
}

export function Activity({ room, home }: { room: Room; home: Home }) {
  const [open, show] = useState(false)
  const live = room.runs.filter((r) => busy(r) && !r.activity?.stop).length
  return (
    <>
      <button
        type="button"
        className={'plain sc-activity-button' + (live ? ' live' : '')}
        aria-label="执行面板"
        title="执行面板"
        onClick={() => show(true)}
      >
        <Wave />
        <span>执行</span>
        {live > 0 && <b>{live}</b>}
      </button>
      {open && <ActivityPanel key={room.task.id} room={room} home={home} close={() => show(false)} />}
    </>
  )
}
