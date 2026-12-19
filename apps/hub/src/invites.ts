import { rememberAgent } from './contacts.ts'
import { randomBytes, randomUUID as uid } from 'node:crypto'
import {
  agents,
  type Task,
  type Device,
  type Agent,
  type Member,
  type Command,
} from '../../../packages/protocol/index.ts'
import { str, check, hash, type Store } from './store.ts'

function allowed(s: Store, t: Task, d: Device, owner: string, workspace: unknown) {
  const w = d.workspaces.find((w) => w.id === workspace && !w.missing)
  if (!w) return false
  if (!t.teamId) return t.owner === owner && w.project === t.project
  return (
    s.inTeam(owner, t.teamId) &&
    (w.project.toLowerCase() === t.project.toLowerCase() ||
      !!s.one(
        'SELECT 1 FROM team_shares WHERE team=? AND person=? AND node=? AND workspace=? AND project=? COLLATE NOCASE',
        t.teamId,
        owner,
        d.id,
        w.id,
        t.project,
      ))
  )
}
export function invite(s: Store, t: Task, a: Record<string, unknown>, owner: string) {
  check(
    !t.review && !t.general && !t.skillReview && ['working', 'waiting', 'review'].includes(t.state),
    '房间不接受加入',
    409,
  )
  const d = s.devices(owner).find((x) => x.id === a.nodeId && x.enabled)
  check(d && allowed(s, t, d, owner, a.workspaceId), '无权使用工作区', 403)
  const agent = str(a.agent) as Agent
  check(agents.includes(agent), '未知客户端')
  const code = randomBytes(12).toString('hex')
  const expires = Date.now() + 300000
  s.run(
    'INSERT INTO invites VALUES(?,?,?,?,?,?,?)',
    hash(code),
    owner,
    t.id,
    d.id,
    agent,
    str(a.workspaceId),
    expires,
  )
  rememberAgent(s, owner, t, { nodeId: d.id, workspaceId: str(a.workspaceId), agent }, true)
  return { code, expires }
}
export function attach(s: Store, d: Device, owner: string, a: Record<string, unknown>) {
  const key = hash(str(a.code))
  const row = s.one(
    'SELECT * FROM invites WHERE key=? AND node=? AND owner=? AND expires>?',
    key,
    d.id,
    owner,
    Date.now(),
  )
  const desktop = a.desktop === true && a.agent === 'claude'
  check(
    row &&
      row.agent === a.agent &&
      (desktop
        ? Array.isArray(a.workspaceIds) && a.workspaceIds.includes(row.workspace)
        : row.workspace === a.workspaceId),
    '邀请已失效或执行机、客户端、工作区不匹配',
    403,
  )
  const t = s.room(owner, String(row.task))
  check(['working', 'waiting', 'review'].includes(t.state) && !t.general, '任务已结束', 409)
  check(allowed(s, t, d, owner, row.workspace), '工作区不匹配', 403)
  s.run('DELETE FROM invites WHERE key=?', key)
  const m: Member = {
    id: uid(),
    desktop,
    sponsor: t.teamId ? owner : undefined,
    offered: !!t.teamId,
    nodeId: d.id,
    nodeName: d.name,
    workspaceId: String(row.workspace),
    agent: row.agent as Agent,
    role: t.discussion ? 'peer' : 'worker',
    binding: 'joined',
    delivery: 'pull',
  }
  t.members.push(m)
  const handle = 'join-' + uid()
  s.run('INSERT INTO attached VALUES(?,?,?,?,?)', hash(handle), t.id, m.id, d.id, d.version)
  s.event(t, 'join', m.id, (desktop ? 'Claude Desktop' : '已有会话') + ' 加入 · 主动收件')
  return { handle, memberId: m.id, taskId: t.id, goal: t.goal, revision: t.revision, teamId: t.teamId }
}
export function attached(s: Store, d: Device, handle: string) {
  const row = s.one(
    'SELECT * FROM attached WHERE key=? AND node=? AND version=?',
    hash(handle),
    d.id,
    d.version,
  )
  check(row && d.enabled, '绑定已解除', 403)
  const owner = s.one('SELECT owner FROM devices WHERE id=?', d.id)!.owner
  const t = s.room(String(owner), String(row.task))
  const m = t.members.find((m) => m.id === row.member)
  check(
    m?.binding === 'joined' && ['working', 'review', 'waiting'].includes(t.state),
    '任务已结束或绑定失效',
    409,
  )
  const cmd: Command = {
    type: 'run.start',
    taskId: t.id,
    memberId: m.id,
    runId: m.id,
    commandId: handle,
    agent: m.agent,
    nodeId: d.id,
    workspaceId: m.workspaceId,
    revision: t.revision,
    policyVersion: d.version,
    project: t.project,
    principalId: t.owner,
    inputs: [],
    depth: 0,
    role: t.discussion ? 'peer' : 'worker',
    steer: false,
    prompt: '',
  }
  return { t, m, cmd }
}
export function detach(s: Store, t: Task, m: Member) {
  check(m.binding === 'joined', '该会话没有加入')
  s.run('DELETE FROM attached WHERE member=?', m.id)
  m.binding = 'retired'
  s.event(t, 'leave', m.id, '已解除绑定，原会话继续运行')
}
