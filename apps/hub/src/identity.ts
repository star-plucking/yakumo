import { check, str, type Store } from './store.ts'
import { identityId, profile } from './bots.ts'

export function subject(s: Store, owner: string, body: Record<string, unknown>) {
  const d = s.devices(owner).find((d) => d.id === body.nodeId && d.enabled)
  const w = d?.workspaces.find((w) => w.id === body.workspaceId)
  const r = d?.runtimes.find((r) => r.kind === body.agent)
  check(d && w && r, '这位智能体未在你的设备登记', 403)
  const bot = profile(s, owner, d.id, w.id, body.botId)
  check(!bot || bot.agent === r.kind, '角色与客户端不匹配', 403)
  return {
    owner,
    nodeId: d.id,
    workspaceId: w.id,
    project: w.project,
    agent: r.kind,
    botId: bot?.id,
    version: d.version,
    notes: !!d.identities,
  }
}

export function history(s: Store, owner: string, body: Record<string, unknown>) {
  const x = subject(s, owner, body)
  const id = identityId(owner, x.nodeId, x.workspaceId, x.agent, x.botId)
  const inbox = s.visible(owner).flatMap((t) => {
    const ids = new Set(
      t.members
        .filter(
          (m) =>
            (m.sponsor ?? t.owner) === owner &&
            m.nodeId === x.nodeId &&
            m.workspaceId === x.workspaceId &&
            m.agent === x.agent &&
            !m.bot?.temporary &&
            m.bot?.id === x.botId &&
            !m.desktop,
        )
        .map((m) => m.id),
    )
    if (!ids.size) return []
    const runs = s.runs(t.id).filter((r) => ids.has(r.memberId) && !r.activity?.stop)
    const queued = runs.filter((r) => ['queued', 'received', 'pending'].includes(r.stage)).length
    const active = runs.filter((r) => r.stage === 'accepted').length
    const recent = runs.at(-1)
    const received = runs.findLast(
      (r) => r.sourceSeq && r.stage !== 'queued' && r.stage !== 'unknown',
    )?.sourceSeq
    const direct = !!(
      t.discussion &&
      !t.teamId &&
      t.owner === owner &&
      t.members.length === 1 &&
      !t.members[0].binding &&
      !s.one(
        "SELECT 1 FROM shares WHERE owner=? AND project=? AND scope IN ('',?)",
        owner,
        t.project,
        t.id,
      )
    )
    return [{ taskId: t.id, queued, active, direct, received, last: recent?.stage }]
  })
  return { id, inbox }
}

export function notes(s: Store, owner: string, body: Record<string, unknown>) {
  const x = subject(s, owner, body)
  check(x.notes, '请先更新此设备的助手', 409)
  const value = body.value === undefined ? undefined : body.value === '' ? '' : str(body.value, 4000)
  return { ...x, value }
}
