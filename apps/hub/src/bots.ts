import { randomUUID as uid } from 'node:crypto'
import type { Agent, Bot, Device, Identity, Task, Fork } from '../../../packages/protocol/index.ts'
import { check, hash, str, type Store } from './store.ts'

export function identityId(
  owner: string,
  nodeId: string,
  workspaceId: string,
  agent: Agent,
  botId?: string,
) {
  return botId ?? hash(JSON.stringify([owner, nodeId, workspaceId, agent]))
}

export function bots(s: Store, owner: string): Bot[] {
  return s.db
    .prepare(
      'SELECT id,node AS nodeId,workspace AS workspaceId,agent,name,duty FROM bots WHERE owner=? ORDER BY rowid',
    )
    .all(owner) as unknown as Bot[]
}
export function profile(
  s: Store,
  owner: string,
  node: string,
  workspace: string,
  id: unknown,
): (Identity & { agent: Agent }) | undefined {
  if (id === undefined) return
  const row = s.one(
    'SELECT id,agent,name,duty FROM bots WHERE owner=? AND node=? AND workspace=? AND id=?',
    owner,
    node,
    workspace,
    str(id, 64),
  )
  check(row, '固定角色不属于这台电脑或工作区', 403)
  return {
    id: String(row.id),
    agent: row.agent as Agent,
    name: String(row.name),
    duty: String(row.duty),
  }
}

export function saveBot(s: Store, owner: string, devices: Device[], a: Record<string, unknown>) {
  const current = a.id ? bots(s, owner).find((b) => b.id === a.id) : undefined
  if (a.id) check(current, '找不到你的角色', 404)
  if (a.remove) {
    check(current, '请选择要删除的角色')
    check(!s.one('SELECT 1 FROM team_shares WHERE bot=?', current.id), '请先撤回该角色的团队共享', 409)
    s.run('DELETE FROM bots WHERE owner=? AND id=?', owner, current.id)
    return { removed: true }
  }
  const node = current?.nodeId ?? str(a.nodeId)
  const workspace = current?.workspaceId ?? str(a.workspaceId)
  const agent = current?.agent ?? (a.agent === undefined ? 'codex' : str(a.agent))
  const d = devices.find((d) => d.id === node && d.enabled)
  check(
    d &&
      d.multiAgent &&
      (agent === 'codex' || d.identities) &&
      d.workspaces.some((w) => w.id === workspace && !w.missing) &&
      d.runtimes.some((r) => r.kind === agent),
    '请选择已启用此 AI 的电脑和目录',
    403,
  )
  const name = str(a.name, 32),
    duty = str(a.duty, 1200)
  const id = current?.id ?? uid()
  check(
    !s.one(
      'SELECT 1 FROM bots WHERE owner=? AND node=? AND workspace=? AND name=? AND id<>?',
      owner,
      node,
      workspace,
      name,
      id,
    ),
    '此目录已有同名角色',
    409,
  )
  s.run(
    'INSERT INTO bots(id,owner,node,workspace,name,duty,agent) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,duty=excluded.duty',
    id,
    owner,
    node,
    workspace,
    name,
    duty,
    agent,
  )
  return { id }
}

export function forkSpec(value: unknown): Fork {
  check(value && typeof value === 'object', '请输入分身名称和分工目标')
  const spec = value as Record<string, unknown>
  return { name: str(spec.name, 32), goal: str(spec.goal, 1600) }
}
export function newIdentity(t: Task, spec: Fork, sourceBotId?: string): Identity {
  check(
    !t.members.some((m) => !m.binding && m.bot?.name === spec.name),
    '房间里已有同名角色，请换个名字',
    409,
  )
  return { id: uid(), temporary: true, sourceBotId, name: spec.name, duty: spec.goal }
}
