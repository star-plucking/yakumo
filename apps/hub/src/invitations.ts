import type { Invitation } from '../../../packages/protocol/invitations.ts'
import { knownPerson, rememberPerson } from './contacts.ts'
import { acceptPersonKey, invitePerson } from './people.ts'
import { inviteTeam, joinTeamKey, teamInfo } from './teams.ts'
import { check, hash, str, type Store } from './store.ts'

// The inbox indexes active tickets. The random bearer code is never returned for a direct invitation.
export function invitations(s: Store, person: string): Invitation[] {
  return s.db
    .prepare(
      `
    SELECT i.key id,t.owner,i.person,CASE WHEN t.scope='' THEN 'project' ELSE 'room' END scope,
      t.task target,t.project label,t.expires
    FROM invite_inbox i JOIN tickets t ON t.key=i.key AND t.person=i.person
    WHERE (t.owner=? OR i.person=?) AND t.expires>?
    UNION ALL
    SELECT i.key,g.creator,i.person,'team',g.id,g.name,k.expires
    FROM invite_inbox i JOIN team_tickets k ON k.key=i.key JOIN teams g ON g.id=k.team
    WHERE (g.creator=? OR i.person=?) AND k.expires>?
    ORDER BY expires DESC
  `,
    )
    .all(person, person, Date.now(), person, person, Date.now()) as unknown as Invitation[]
}

export function sendInvitation(s: Store, owner: string, a: Record<string, unknown>) {
  const person = str(a.person, 64)
  check(person !== owner && knownPerson(s, owner, person), '请选择最近邀请过的成员', 403)
  const scope = a.scope
  const target = str(a.target)
  const team = scope === 'team'
  const task = team ? undefined : s.room(owner, target)
  let label: string
  if (team) {
    const info = teamInfo(s, owner, target)
    check(info.creator === owner, '只有团队创建者可以邀请', 403)
    check(!s.inTeam(person, target), '对方已在团队中', 409)
    label = info.name
  } else {
    check(
      task && task.owner === owner && !task.teamId && !task.general && !task.skillReview,
      '只有房主可以邀请',
      403,
    )
    check(scope === 'room' || scope === 'project', '请选择邀请范围')
    label = task.project
  }
  const existing = invitations(s, owner).find(
    (i) =>
      i.owner === owner &&
      i.person === person &&
      i.scope === scope &&
      (scope === 'project' ? i.label === label : i.target === target),
  )
  if (existing) return existing
  const ticket = task ? invitePerson(s, task, { person, scope }) : inviteTeam(s, owner, target)
  const id = hash(ticket.code)
  s.run('INSERT INTO invite_inbox VALUES(?,?)', id, person)
  if (team) rememberPerson(s, owner, person)
  return { id, person, owner, scope, target, label, expires: ticket.expires }
}

export function respondInvitation(s: Store, viewer: string, id: string, action: unknown) {
  const invite = invitations(s, viewer).find((x) => x.id === id)
  check(invite, '邀请已处理、过期或被撤回', 404)
  const { owner, person, scope } = invite
  const team = scope === 'team'
  check(action === 'withdraw' ? owner === viewer : person === viewer, '无权处理这条邀请', 403)
  if (action === 'accept') {
    if (team) joinTeamKey(s, person, id)
    else acceptPersonKey(s, person, id)
  } else {
    check(action === 'decline' || action === 'withdraw', '无效的邀请操作')
    s.run(team ? 'DELETE FROM team_tickets WHERE key=?' : 'DELETE FROM tickets WHERE key=?', id)
  }
  return invite
}
