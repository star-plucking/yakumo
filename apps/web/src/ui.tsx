import {
  CodeXml,
  Terminal,
  Sparkles,
  Workflow,
  Bot,
  ClipboardCheck,
  Braces,
  Binary,
  ShieldCheck,
  FlaskConical,
} from 'lucide-react'
import type { Member, Task, Stage } from '../../../packages/protocol/index.ts'
export const fileSize = (n: number) =>
  n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB'
export const labels: Record<Task['state'], string> = {
  working: '进行中',
  waiting: '等待继续',
  review: '待验收',
  done: '已完成',
  stopping: '停止中',
  cancelled: '已取消',
}
export const stages: Record<Stage, string> = {
  queued: '排队中',
  received: '设备已接收',
  pending: '等待下一轮',
  accepted: '会话已接收',
  completed: '运行完成',
  failed: '运行失败',
  unknown: '待核对',
  stopped: '已停止',
}
export const access: Record<string, string> = {
  confirmed: '完全访问已确认',
  limited: '客户端权限受限',
  requested: '完全访问已请求，未确认',
}
export const verbs: Record<string, string> = {
  delegate: '派发分工',
  revision: '更新验收条件',
  goal: '创建任务',
  review: '提交验收',
  result: '提交复测结果',
  failed: '运行失败',
  limit: '等待用户',
  unknown: '待核对',
}

export async function api<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(
    '/api' + path,
    body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {},
  )
  const value = await res.json()
  if (!res.ok) throw Object.assign(new Error(value.error), { status: res.status })
  return value
}
export function Status({ state }: { state: Task['state'] }) {
  return (
    <span className={'badge ' + state}>
      <i />
      {labels[state]}
    </span>
  )
}

export function Avatar({
  m,
  agent,
  name,
  manager = false,
  person,
}: {
  m?: Member
  agent?: Member['agent']
  name?: string
  manager?: boolean
  person?: string
}) {
  const kind = m?.agent ?? agent
  const label = m?.bot?.name ?? name
  const tester = label && /测|验证/.test(label),
    checker = label && /审|检|核/.test(label)
  const Icon = manager
    ? Sparkles
    : tester
      ? FlaskConical
      : checker
        ? ShieldCheck
        : kind === 'codex'
          ? CodeXml
          : kind === 'dsh'
            ? Terminal
            : kind === 'antigravity'
              ? Workflow
              : kind === 'claude'
                ? Braces
                : kind === 'zcode'
                  ? Binary
                  : kind === 'action'
                    ? ClipboardCheck
                    : Bot
  return (
    <span
      aria-hidden="true"
      className={
        'avatar ' +
        (manager ? 'chief' : person ? 'user' : (kind ?? 'bot')) +
        (m?.bot?.temporary ? ' temporary' : '') +
        (tester ? ' tester' : checker ? ' checker' : '')
      }
    >
      {person ? person.slice(0, 1).toUpperCase() : <Icon />}
    </span>
  )
}
