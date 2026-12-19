import { randomUUID } from 'node:crypto'
import {
  baseId,
  engine,
  factory,
  digest,
  validateQuestion,
} from '../../../packages/coordination-core/runtime.ts'
import type { Bundle, Question } from '../../../packages/coordination-core/types.ts'
import type { GoalSpec, Settings } from '../../../packages/protocol/coordination.ts'
import { check, str, type Store } from './store.ts'

export function settings(s: Store, owner: string): Settings {
  return (
    s.all<Settings>('SELECT data FROM evolution_settings WHERE owner=?', owner)[0] ?? {
      enabled: false,
      daily: 1,
      attempts: 3,
      active: baseId,
      since: 0,
    }
  )
}
export function bundle(s: Store, owner: string, id = baseId): Bundle {
  if (id === baseId) return factory
  const row = s.all<{ files: Bundle }>('SELECT data FROM cores WHERE owner=? AND id=?', owner, id)[0]
  check(row && digest(row.files) === id, '协作核心版本不存在或内容已改变', 409)
  return row.files
}
export function core(s: Store, owner: string, id?: string) {
  return engine(bundle(s, owner, id))
}
export function question(q: Question) {
  try {
    validateQuestion(q)
  } catch (error) {
    check(false, (error as Error).message)
  }
  return { id: randomUUID(), text: q.text, options: q.options }
}
export function clarify(s: Store, owner: string, id: string, spec: GoalSpec) {
  const q = core(
    s,
    owner,
    id,
  )({
    phase: 'clarify',
    goal: spec.goal,
    criteria: spec.criteria,
    answers: spec.answers.map((x) => x.answer),
  }).question
  if (q) spec.pending = question(q)
  return spec
}
export function answer(spec: GoalSpec | undefined, a: Record<string, unknown>) {
  check(spec?.pending && spec.pending.id === a.questionId, '问题已变更或已经回答', 409)
  spec.answers.push({ question: spec.pending.text, answer: str(a.answer, 1200) })
  delete spec.pending
}
export function describeGoal(spec: GoalSpec) {
  return [spec.goal, ...spec.answers.map((x) => x.question + '\n用户决定：' + x.answer)].join('\n')
}
