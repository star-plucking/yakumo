import { randomUUID as uid } from 'node:crypto'
import type { Task, Device, Memory, RoomEvent } from '../../../packages/protocol/index.ts'
import { check, str, type Store } from './store.ts'

export function generalRoom(s: Store, owner: string) {
  const [existing] = s.all<Task>(
    "SELECT data FROM tasks WHERE owner=? AND json_extract(data,'$.general')=1",
    owner,
  )
  if (existing) return existing
  const t: Task = {
    general: true,
    owner,
    id: uid(),
    goal: '总聊',
    criteria: '',
    project: '@general',
    state: 'working',
    revision: 1,
    seq: 0,
    members: [],
    assignments: [],
    artifacts: [],
  }
  s.save(t)
  return t
}
export function manager(t: Task, devices: Device[]) {
  const d = devices.find((d) => d.online && !d.paused && d.manager)
  check(d?.manager, '主管设备未上线，请检查中心机 Node', 409)
  let m = t.members.find((m) => m.nodeId === d.id && m.agent === d.manager)
  if (!m) {
    m = {
      id: uid(),
      agent: d.manager,
      nodeName: d.name,
      nodeId: d.id,
      workspaceId: '@general',
      role: 'lead',
      delivery: 'queue',
    }
    t.members.push(m)
  }
  return m
}
export function memories(s: Store, owner: string): Memory[] {
  return s.db
    .prepare('SELECT label,value,updated FROM memories WHERE owner=? ORDER BY updated DESC')
    .all(owner) as unknown as Memory[]
}
export function memory(s: Store, t: Task, a: Record<string, unknown>) {
  const label = str(a.label, 64)
  const remove = a.action === 'forget'
  const existed = s.one('SELECT label FROM memories WHERE owner=? AND label=?', t.owner, label)
  if (remove) {
    check(existed, '这条记忆已不存在', 404)
    s.run('DELETE FROM memories WHERE owner=? AND label=?', t.owner, label)
  } else {
    check(existed || memories(s, t.owner).length < 64, '长期记忆已满，请先整理', 409)
    s.run(
      'INSERT INTO memories VALUES(?,?,?,?) ON CONFLICT(owner,label) DO UPDATE SET value=excluded.value,updated=excluded.updated',
      t.owner,
      label,
      str(a.value, 512),
      Date.now(),
    )
  }
  if (existed) t.contextAfter = t.seq
  s.event(
    t,
    'memory',
    'system',
    (remove ? '已忘记 · ' : existed ? '已更新记忆 · ' : '已记住 · ') + label,
  )
  return { label, removed: remove }
}
export function overview(s: Store, t: Task, sourceSeq: number) {
  const recent = s
    .all<RoomEvent>(
      `SELECT data FROM events WHERE task=? AND seq>?
    AND json_extract(data,'$.kind') IN ('message','completed','linked')
    AND (seq<? OR json_extract(data,'$.kind')='completed') ORDER BY seq DESC LIMIT 18`,
      t.id,
      t.contextAfter ?? 0,
      sourceSeq,
    )
    .reverse()
  const archived = s.archives(t.owner)
  const tasks = s
    .visible(t.owner)
    .filter((x) => !archived.has(x.id))
    .slice(0, 15)
  return {
    memories: memories(s, t.owner),
    recent: recent.map((e) => ({
      from: e.actor === t.owner ? '用户' : e.kind === 'linked' ? '任务动态' : '主管',
      text: e.text.slice(0, 1000),
    })),
    tasks: tasks.map(summary),
  }
}
export function summary(t: Task) {
  return {
    id: t.id,
    teamId: t.teamId,
    project: t.project,
    owner: t.owner,
    goal: t.goal.slice(0, 200),
    revision: t.revision,
    state: t.state,
    awaitingFirstMessage: t.awaitingFirstMessage,
    discussion: !!t.discussion,
    lead: t.discussion ? undefined : t.members[0]?.nodeName,
    agent: t.members[0]?.agent,
  }
}
export function recall(s: Store, t: Task, a: Record<string, unknown>) {
  const q = str(a.query, 128)
  const messages = s.all<RoomEvent>(
    `SELECT data FROM events WHERE task=? AND seq>? AND json_extract(data,'$.kind') IN ('message','completed','linked')
    AND instr(json_extract(data,'$.text'),?)>0 ORDER BY seq DESC LIMIT 12`,
    t.id,
    t.contextAfter ?? 0,
    q,
  )
  const tasks = s
    .visible(t.owner)
    .filter((x) => x.project.includes(q) || x.goal.includes(q))
    .slice(0, 15)
  return {
    messages: messages.map((e) => ({
      time: e.time,
      from: e.actor === t.owner ? '用户' : '主管或任务',
      text: e.text.slice(0, 1200),
    })),
    tasks: tasks.map(summary),
  }
}
