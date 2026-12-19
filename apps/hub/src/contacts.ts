import type { Member, Task } from '../../../packages/protocol/index.ts'
import type { RecentAgent } from '../../../packages/protocol/invitations.ts'
import type { Store } from './store.ts'

export function rememberPerson(s: Store, owner: string, person: string) {
  s.run('INSERT OR REPLACE INTO recent_people(owner,person) VALUES(?,?)', owner, person)
}

export function knownPerson(s: Store, owner: string, person: string) {
  return !!s.one(
    'SELECT 1 FROM recent_people r JOIN users u ON r.person=u.name WHERE r.owner=? AND r.person=?',
    owner,
    person,
  )
}

export function rememberAgent(
  s: Store,
  owner: string,
  t: Task,
  m: Pick<Member, 'agent' | 'nodeId' | 'workspaceId' | 'shareId' | 'bot'>,
  session = false,
) {
  if (t.general || t.skillReview || m.agent === 'action' || m.bot?.temporary) return
  const ref: RecentAgent = {
    teamId: t.teamId,
    project: t.project,
    nodeId: m.nodeId,
    workspaceId: m.workspaceId,
    agent: m.agent,
    shareId: m.shareId,
    botId: m.bot?.id,
    session: session || undefined,
  }
  s.run('INSERT OR REPLACE INTO recent_agents(owner,data) VALUES(?,?)', owner, JSON.stringify(ref))
}

export function contacts(s: Store, owner: string) {
  const recentPeople = s.db
    .prepare(
      'SELECT r.person FROM recent_people r JOIN users u ON u.name=r.person WHERE r.owner=? AND r.person<>? ORDER BY r.rowid DESC',
    )
    .all(owner, owner)
    .map((r) => String(r.person))
  const recentAgents = s.all<RecentAgent>(
    `SELECT r.data FROM recent_agents r WHERE r.owner=? AND
    (json_extract(r.data,'$.teamId') IS NULL OR EXISTS(
      SELECT 1 FROM team_members m WHERE m.team=json_extract(r.data,'$.teamId') AND m.person=r.owner))
    AND (json_extract(r.data,'$.shareId') IS NULL OR EXISTS(
      SELECT 1 FROM team_shares h WHERE h.id=json_extract(r.data,'$.shareId')))
    ORDER BY r.rowid DESC`,
    owner,
  )
  return { recentPeople, recentAgents }
}
