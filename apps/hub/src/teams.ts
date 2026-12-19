import { rememberPerson } from './contacts.ts'
import { randomUUID } from 'node:crypto'
import { identityId, profile } from './bots.ts'
import type {
  Device,
  Team,
  TeamShare,
  TeamTarget,
  Member,
  Task,
} from '../../../packages/protocol/index.ts'
import { check, str, strings, hash, token, type Store } from './store.ts'

export function createTeam(s: Store, person: string, name: unknown) {
  const id = '@team:' + randomUUID()
  const label = str(name, 64)
  check(!s.one('SELECT 1 FROM teams WHERE creator=? AND name=?', person, label), '你已创建同名团队', 409)
  s.run('INSERT INTO teams VALUES(?,?,?)', id, label, person)
  s.run('INSERT INTO team_members VALUES(?,?)', id, person)
  return { id }
}
export function teamInfo(s: Store, person: string, id: string) {
  const team = s.one('SELECT id,name,creator FROM teams WHERE id=?', id)
  check(team && s.inTeam(person, id), '未加入该团队', 403)
  return { id, name: String(team.name), creator: String(team.creator) }
}
export function inviteTeam(s: Store, person: string, id: string) {
  const team = teamInfo(s, person, id)
  check(team.creator === person, '仅创建人可发邀请链接', 403)
  const code = token()
  const expires = Date.now() + 86400000
  s.run('DELETE FROM team_tickets WHERE expires<=?', Date.now())
  s.run('INSERT INTO team_tickets VALUES(?,?,?)', hash(code), id, expires)
  return { code, expires }
}
export function teamTicket(s: Store, code: unknown) {
  return teamByKey(s, hash(str(code, 128)))
}
function teamByKey(s: Store, key: string) {
  const row = s.one(
    'SELECT t.id,t.name,t.creator FROM teams t JOIN team_tickets k ON t.id=k.team WHERE k.key=? AND k.expires>?',
    key,
    Date.now(),
  )
  check(row, '团队邀请已使用或已过期，请获取新链接', 403)
  return { id: String(row.id), name: String(row.name), creator: String(row.creator) }
}
export function joinTeam(s: Store, person: string, code: unknown) {
  return joinTeamKey(s, person, hash(str(code, 128)))
}
export function joinTeamKey(s: Store, person: string, key: string) {
  const team = teamByKey(s, key)
  const addressed = s.one('SELECT person FROM invite_inbox WHERE key=?', key)
  check(!addressed || addressed.person === person, '邀请不属于此账号', 403)
  check(!s.inTeam(person, team.id), '你已在这个团队里', 409)
  s.run(
    'DELETE FROM team_tickets WHERE key=? OR (team=? AND key IN (SELECT key FROM invite_inbox WHERE person=?))',
    key,
    team.id,
    person,
  )
  rememberPerson(s, team.creator, person)
  s.run('INSERT INTO team_members VALUES(?,?)', team.id, person)
  return team
}
export function teammates(s: Store, person: string) {
  return s.db
    .prepare(
      'SELECT DISTINCT b.person FROM team_members a JOIN team_members b ON a.team=b.team WHERE a.person=?',
    )
    .all(person)
    .map((r) => String(r.person))
}
export function teamMembers(s: Store, id: string) {
  return s.db
    .prepare('SELECT person FROM team_members WHERE team=? ORDER BY rowid')
    .all(id)
    .map((r) => String(r.person))
}

export function sharesFor(
  s: Store,
  person: string,
  id: string,
  a: Record<string, unknown>,
  d: Device,
): TeamShare[] {
  teamInfo(s, person, id)
  check(d.enabled && d.online && !d.paused && d.teamSharing, '请使用在线且已更新的助手', 409)
  const w = d.workspaces.find((w) => w.id === a.workspaceId && !w.missing)
  check(w, '请选择自己登记的工作区', 403)
  const project = s.projectName(id, str(a.project, 128))
  const mode = a.mode
  check(mode === 'work' || mode === 'peer', '请选择共享方式')
  const picks = strings(a.agents)
  check(picks.length, '至少选一位智能体')
  return picks.map((choice) => {
    const botId = choice.startsWith('bot:') ? choice.slice(4) : undefined
    const kind = botId ? profile(s, person, d.id, w.id, botId)!.agent : choice
    const allowForks = kind === 'codex' && a.allowForks === true
    if (botId || allowForks)
      check(d.multiAgent && (kind === 'codex' || d.identities), '请先升级助手', 409)
    const r = d.runtimes.find((r) => r.kind === kind && !r.blocked)
    check(r, '请选择本机可用的智能体', 403)
    check(
      !s.one(
        'SELECT 1 FROM team_shares WHERE team=? AND node=? AND workspace=? AND agent=? AND bot=?',
        id,
        d.id,
        w.id,
        kind,
        botId ?? '',
      ),
      '该智能体已共享，如需变更请先撤回',
      409,
    )
    return {
      id: randomUUID(),
      botId,
      allowForks,
      teamId: id,
      owner: person,
      nodeId: d.id,
      workspaceId: w.id,
      agent: r.kind,
      project,
      localProject: w.project,
      mode,
      version: d.version,
    }
  })
}

export function teamTargets(s: Store, teamId: string, online: (id: string) => boolean): TeamTarget[] {
  const rows = s.db
    .prepare(
      `SELECT a.data AS share,d.data AS device,b.name AS botName FROM team_shares a LEFT JOIN bots b ON b.id=a.bot
    JOIN devices d ON a.node=d.id AND a.person=d.owner
    JOIN team_members m ON m.team=a.team AND m.person=a.person
    WHERE a.team=? ORDER BY a.rowid`,
    )
    .all(teamId)
  const projects = new Map(s.teamProjects(teamId).map((p) => [p.toLowerCase(), p]))
  return rows.map((row) => {
    const x: TeamShare = JSON.parse(String(row.share))
    const d: Device = JSON.parse(String(row.device))
    const w = d.workspaces.find((w) => w.id === x.workspaceId && w.project === x.localProject)
    const r = d.runtimes.find((r) => r.kind === x.agent)
    const blocked =
      !d.enabled || d.version !== x.version
        ? '已撤销'
        : !online(d.id)
          ? '离线'
          : !d.teamSharing || (x.botId && (!d.multiAgent || (x.agent !== 'codex' && !d.identities)))
            ? '请更新助手'
            : d.paused
              ? '暂停接单'
              : !w || w.missing
                ? '目录失效'
                : !r
                  ? '客户端不可用'
                  : r.blocked
    return {
      identityId: identityId(x.owner, x.nodeId, x.workspaceId, x.agent, x.botId),
      shareId: x.id,
      botId: x.botId,
      botName: row.botName ? String(row.botName) : undefined,
      allowForks: x.allowForks,
      multiAgent: d.multiAgent,
      identities: d.identities,
      chatPermissions: d.chatPermissions,
      chatFiles: d.chatFiles,
      nativeSkills: d.nativeSkills?.filter((sk) => sk.workspaceId === x.workspaceId),
      reviewCapable: d.reviewCapable,
      projectReview: d.projectReview,
      teamId,
      owner: x.owner,
      nodeId: d.id,
      nodeName: d.name,
      workspaceId: x.workspaceId,
      alias: w?.alias ?? '原工作区',
      project: projects.get(x.project.toLowerCase())!,
      agent: x.agent,
      delivery: r?.delivery ?? '',
      mode: x.mode,
      blocked,
      base: w?.base ?? '',
      dirty: w?.dirty,
    }
  })
}
export function myTeams(s: Store, person: string, online: (id: string) => boolean): Team[] {
  return s.db
    .prepare('SELECT team FROM team_members WHERE person=? ORDER BY rowid')
    .all(person)
    .map((row) => {
      const id = String(row.team)
      return {
        ...teamInfo(s, person, id),
        people: teamMembers(s, id),
        projects: s.teamProjects(id),
        targets: teamTargets(s, id, online),
      }
    })
}

// Every room keeps the publication ID it was created with. Re-sharing creates a new authorization.
export function teamPermission(s: Store, t: Task, m: Member, d: Device) {
  if (!t.teamId) return
  const x = s.all<TeamShare>(
    'SELECT data FROM team_shares WHERE id=? AND team=?',
    m.shareId ?? '',
    t.teamId,
  )[0]
  return x &&
    d.enabled &&
    d.teamSharing &&
    x.version === d.version &&
    d.id === x.nodeId &&
    s.inTeam(t.owner, t.teamId) &&
    s.inTeam(x.owner, t.teamId) &&
    x.owner === m.sponsor &&
    x.project.toLowerCase() === t.project.toLowerCase() &&
    x.nodeId === m.nodeId &&
    x.workspaceId === m.workspaceId &&
    x.agent === m.agent &&
    x.botId === (m.bot?.temporary ? m.bot.sourceBotId : m.bot?.id) &&
    (!m.bot || (d.multiAgent && (m.agent === 'codex' || d.identities))) &&
    (!m.bot?.temporary || x.allowForks || x.owner === t.owner) &&
    (x.mode === 'work' || m.role === 'peer') &&
    d.workspaces.some((w) => w.id === x.workspaceId && w.project === x.localProject && !w.missing) &&
    d.runtimes.some((r) => r.kind === x.agent && !r.blocked)
    ? x
    : undefined
}
