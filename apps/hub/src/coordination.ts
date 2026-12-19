import { check, str } from './store.ts'
import type { Member, RoomEvent } from '../../../packages/protocol/index.ts'
import type { ChatTurn } from './chat-permissions.ts'

export type Delivery = { member: Member; turn: ChatTurn }
export type ExecutionPlan = Pick<RoomEvent, 'executor' | 'parallel'>

// Build all candidate turns with the normal permission checks first. A plan can
// narrow those permissions, never add a new executor.
export function coordinate(deliveries: Delivery[], plan: ExecutionPlan, once: string[]) {
  const allowed = deliveries.filter((x) => x.turn.execution)
  const allowedIds = new Set(allowed.map((x) => x.member.id))
  if (plan.parallel !== undefined) {
    check(
      !plan.executor && Array.isArray(plan.parallel) && plan.parallel.length >= 2,
      '并行执行需要明确分配至少两位成员',
    )
    const seen = new Set<string>(),
      instructions = new Set<string>()
    for (const job of plan.parallel) {
      check(
        allowedIds.has(job?.id) && !seen.has(job.id),
        '只能给已点名且有权执行的成员分别分配一次',
        403,
      )
      const text = str(job.instruction, 4000)
      check(!instructions.has(text), '请为并行成员填写不同的分工')
      seen.add(job.id)
      instructions.add(text)
    }
    return seen
  }
  if (plan.executor !== undefined) {
    check(allowedIds.has(plan.executor), '指定执行者没有本条执行权限', 403)
    return new Set([plan.executor])
  }
  const first =
    allowed.find((x) => once.includes(x.member.id)) ??
    allowed.find((x) => x.turn.nativeSkills?.length) ??
    allowed[0]
  return new Set(first ? [first.member.id] : [])
}
