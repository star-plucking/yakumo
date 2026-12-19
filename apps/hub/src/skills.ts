import brand from '../../../packages/protocol/brand.json' with { type: 'json' }
import { randomUUID } from 'node:crypto'
import type { Skill } from '../../../packages/protocol/index.ts'
import { type Store, check, str } from './store.ts'

const defaults: Skill[] = [
  {
    id: 'evidence',
    name: '证据优先',
    summary: '追问依据，区分事实和推断',
    instructions:
      '区分已验证事实和推断。每个问题写清触发条件、可定位的证据、实际后果与最小复现步骤。无法验证时明确标为存疑，不要假造测试结果。',
  },
  {
    id: 'regression',
    name: '回归检查',
    summary: '从边界条件、并发和旧行为设计测试',
    instructions:
      '检查空输入、边界值、重复操作、并发、失败和恢复路径。给出最小测试数据及可观察的预期结果。区分已运行和建议补充的测试。',
  },
  {
    id: 'minimal',
    name: '最小改动',
    summary: '保留现有接口，优先小范围修复',
    instructions:
      '先说明问题和最小改动点，保持已有接口与无关行为不变。每项建议同时给出可能的副作用和验证方式。',
  },
].map((x) => ({ ...x, version: 1, author: brand.name, builtin: true }))

export function library(s: Store, owner: string) {
  return [
    ...defaults,
    ...s.all<Skill>(
      `SELECT data FROM skills WHERE (team='' AND author=?) OR team IN (SELECT team FROM team_members WHERE person=?) ORDER BY rowid DESC`,
      owner,
      owner,
    ),
  ]
}
export function editSkill(
  s: Store,
  actor: string,
  data: Record<string, unknown>,
  source?: Skill['source'],
) {
  const id = data.id ? str(data.id, 64) : randomUUID()
  const old = s.all<Skill>('SELECT data FROM skills WHERE id=? AND author=?', id, actor)[0]
  if (data.id) check(old, '只能编辑自己创建的技能', 403)
  if (old) check(data.version === old.version, '技能已更新，请重新打开', 409)
  const teamId = old?.teamId ?? (data.teamId ? str(data.teamId, 64) : undefined)
  if (old) check((data.teamId || undefined) === old.teamId, '已有技能不能改变共享范围')
  if (teamId) check(s.inTeam(actor, teamId), '未加入该团队', 403)
  if (data.remove) {
    check(old, '技能不存在', 404)
    s.run('DELETE FROM skills WHERE id=?', id)
    return { id }
  }
  if (data.disabled !== undefined) check(typeof data.disabled === 'boolean', '请选择技能启用状态')
  const skill: Skill = {
    source: old?.source ?? source,
    disabled: data.disabled === undefined ? old?.disabled : data.disabled,
    id,
    author: actor,
    teamId,
    version: (old?.version ?? 0) + 1,
    name: str(data.name, 60),
    summary: data.summary ? str(data.summary, 200) : '',
    instructions: str(data.instructions, 6000),
  }
  s.run(
    'INSERT INTO skills VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
    id,
    actor,
    teamId ?? '',
    JSON.stringify(skill),
  )
  return { id, version: skill.version }
}
export function pickSkills(s: Store, actor: string, teamId: string | undefined, refs: unknown): Skill[] {
  check(Array.isArray(refs), '请选择技能')
  const options = library(s, actor)
  const picked = new Map<string, Skill>()
  for (const ref of refs) {
    const item = options.find((x) => x.id === ref?.id && (x.builtin || x.teamId === teamId))
    check(item, '技能不存在或不属于当前空间', 403)
    check(!item.disabled, '技能已停用，请重新选择', 409)
    check(item.version === ref.version, '技能已改变，请重新选择', 409)
    picked.set(item.id, item)
  }
  return [...picked.values()]
}

/** Preserve the selected version across routine edits. Removal or disablement stops future injection. */
export function activeSkills(s: Store, selected?: Skill[]) {
  return selected?.filter(
    (skill) =>
      skill.builtin ||
      !!s.one("SELECT 1 FROM skills WHERE id=? AND json_extract(data, '$.disabled') IS NOT 1", skill.id),
  )
}
