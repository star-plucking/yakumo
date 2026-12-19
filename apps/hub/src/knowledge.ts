import { randomUUID } from 'node:crypto'
import type { Knowledge, Member, Task } from '../../../packages/protocol/index.ts'
import { check, str, type Store } from './store.ts'

// Folder entries require both machine and workspace identity. The browser owner can manage all scopes.
export function knowledge(s: Store, owner: string, project: string, member?: Member) {
  const rows = s.all<Knowledge>(
    'SELECT data FROM knowledge WHERE owner=? AND project=? ORDER BY rowid DESC',
    owner,
    project,
  )
  return member
    ? rows.filter(
        (n) => !n.workspaceId || (n.nodeId === member.nodeId && n.workspaceId === member.workspaceId),
      )
    : rows
}
export function editKnowledge(
  s: Store,
  owner: string,
  project: string,
  args: Record<string, unknown>,
  task?: Task,
  actor?: Member,
  writer = owner,
) {
  const devices = s.devices(owner).filter((d) => d.enabled)
  const local = args.scope === 'folder'
  check(args.scope === 'project' || local, '选择项目共享或文件夹范围')
  const node = local ? (actor?.nodeId ?? str(args.nodeId)) : ''
  const workspace = local ? (actor?.workspaceId ?? str(args.workspaceId)) : ''
  check(
    owner.startsWith('@team:')
      ? !local && s.teamProjects(owner).includes(project)
      : devices.some(
          (d) =>
            (!local || d.id === node) &&
            d.workspaces.some((w) => w.project === project && (!local || w.id === workspace)),
        ),
    '工作区未登记或无权访问',
    403,
  )
  const label = str(args.label, 80)
  const key = [owner, project, node, workspace, label]
  const previous = s.all<Knowledge>(
    'SELECT data FROM knowledge WHERE owner=? AND project=? AND node=? AND workspace=? AND label=?',
    ...key,
  )[0]
  check(previous?.version === (args.version || undefined), '记忆已变化，请重新读取后再保存', 409)
  if (args.remove === true) {
    check(!actor && previous, '仅用户可删除已有记忆', 403)
    s.run(
      'DELETE FROM knowledge WHERE owner=? AND project=? AND node=? AND workspace=? AND label=?',
      ...key,
    )
    return { removed: true, label }
  }
  const note: Knowledge = {
    label,
    value: str(args.value, 1500),
    version: randomUUID(),
    updated: Date.now(),
    author: actor ? actor.nodeName + ' / ' + actor.agent : writer,
    nodeId: node,
    workspaceId: workspace,
    source: task?.id ?? '',
  }
  s.run('INSERT OR REPLACE INTO knowledge VALUES(?,?,?,?,?,?)', ...key, JSON.stringify(note))
  if (task && !local) s.event(task, 'knowledge', actor?.id ?? owner, '已更新项目记忆 · ' + label)
  return note
}
export function memberNotes(s: Store, t: Task, m: Member) {
  if (t.teamId) return knowledge(s, t.teamId, t.project).filter((n) => !n.nodeId)
  const principal = m.sponsor ?? t.owner
  if (principal === t.owner) return knowledge(s, t.owner, t.project, m)
  const shared = s.canProject(principal, t.owner, t.project)
    ? knowledge(s, t.owner, t.project).filter((n) => !n.nodeId)
    : []
  const local = knowledge(s, principal, m.localProject!, m).filter((n) => !!n.nodeId)
  return [...shared, ...local]
}
export function contextFor(s: Store, t: Task, m: Member) {
  const notes = memberNotes(s, t, m)
  const recent =
    m.role === 'peer'
      ? s
          .events(t.id, Math.max(0, t.seq - 120))
          .filter((e) => ['message', 'edited', 'completed', 'knowledge'].includes(e.kind) && e.text)
          .slice(-16)
          .map((e) => ({
            from: e.actor,
            seq: e.seq,
            editOf: e.editOf,
            replyTo: e.replyTo,
            text: e.text.slice(0, 1200),
            targets: e.targets,
            mentions: e.mentions,
            everyone: e.everyone,
          }))
      : undefined
  return {
    knowledge: notes.slice(0, 32),
    recent,
    members: m.role === 'peer' ? t.members.filter((x) => x.binding !== 'retired') : undefined,
    me: m.id,
  }
}
