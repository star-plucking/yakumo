import { rememberPerson } from './contacts.ts'
import { randomBytes } from 'node:crypto'
import { check, hash, str, type Store } from './store.ts'
import type { Task } from '../../../packages/protocol/index.ts'

export function invitePerson(s: Store, t: Task, a: Record<string, unknown>) {
  const person = str(a.person, 64)
  check(
    !t.general && !t.skillReview && person !== t.owner && person !== 'system',
    '请选择其他账号和普通房间',
  )
  check(a.scope === 'room' || a.scope === 'project', '请选择邀请范围')
  const scope = a.scope === 'project' ? '' : t.id
  check(
    !s.canRead(person, t) || (!scope && !s.canProject(person, t.owner, t.project)),
    '对方已有此权限',
    409,
  )
  const code = randomBytes(16).toString('hex')
  const expires = Date.now() + 86400000
  s.run(
    'DELETE FROM tickets WHERE owner=? AND project=? AND scope=? AND person=?',
    t.owner,
    t.project,
    scope,
    person,
  )
  s.run(
    'INSERT INTO tickets VALUES(?,?,?,?,?,?,?)',
    hash(code),
    t.owner,
    t.project,
    t.id,
    scope,
    person,
    expires,
  )
  rememberPerson(s, t.owner, person)
  return { code, expires, person }
}
export function acceptPerson(s: Store, person: string, code: unknown) {
  return acceptPersonKey(s, person, hash(str(code, 128)))
}
export function acceptPersonKey(s: Store, person: string, key: string) {
  const ticket = s.one(
    'SELECT * FROM tickets WHERE key=? AND person=? AND expires>?',
    key,
    person,
    Date.now(),
  )
  check(ticket, '邀请码无效、账号不匹配或已过期', 403)
  const t = s.room(String(ticket.owner), String(ticket.task))
  check(!t.general && !t.skillReview && t.project === ticket.project, '房间已变化', 409)
  const scope = String(ticket.scope)
  s.run('DELETE FROM tickets WHERE key=?', key)
  if (!scope) {
    s.run('DELETE FROM shares WHERE owner=? AND project=? AND person=?', t.owner, t.project, person)
    s.run('DELETE FROM tickets WHERE owner=? AND project=? AND person=?', t.owner, t.project, person)
  }
  s.run('INSERT OR IGNORE INTO shares VALUES(?,?,?,?)', t.owner, t.project, scope, person)
  rememberPerson(s, t.owner, person)
  s.event(t, 'people', 'system', person + ' 已加入' + (scope ? '房间' : '项目'))
  return { id: t.id }
}
export function people(s: Store, t: Task) {
  if (t.general) return []
  return s.db
    .prepare(
      "SELECT person,CASE WHEN scope='' THEN 'project' ELSE 'room' END AS scope FROM shares WHERE owner=? AND project=? AND scope IN ('',?) ORDER BY person",
    )
    .all(t.owner, t.project, t.id)
}
export function revokePerson(
  s: Store,
  t: Task,
  person: string,
  scope: string,
  withdraw: (t: Task, person: string) => void,
) {
  check(!t.general && !t.skillReview && person !== t.owner, '不能移除房主')
  const key = scope === 'project' ? '' : t.id
  const removed = s.run(
    'DELETE FROM shares WHERE owner=? AND project=? AND scope=? AND person=?',
    t.owner,
    t.project,
    key,
    person,
  )
  check(removed.changes, '授权不存在', 404)
  s.run('DELETE FROM tickets WHERE owner=? AND project=? AND person=?', t.owner, t.project, person)
  const rooms = key
    ? [t]
    : s.all<Task>(
        "SELECT data FROM tasks WHERE owner=? AND json_extract(data,'$.project')=? AND json_extract(data,'$.general') IS NOT 1 AND json_extract(data,'$.teamId') IS NULL",
        t.owner,
        t.project,
      )
  for (const task of rooms) {
    if (s.canRead(person, task)) continue
    withdraw(task, person)
    if (task.id === t.id) s.event(task, 'people', 'system', person + ' 已退出' + (key ? '房间' : '项目'))
  }
}
