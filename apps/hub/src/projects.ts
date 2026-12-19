import type { ProjectRoom } from '../../../packages/protocol/projects.ts'
import type { Store } from './store.ts'

// Only include the metadata missing from /home. File content still goes through the room ACL.
export function projectOverview(s: Store, person: string): ProjectRoom[] {
  const archived = s.archives(person)
  return s
    .visible(person)
    .filter((t) => !archived.has(t.id))
    .map((t) => {
      const activity: ProjectRoom['activity'] = []
      if (t.state === 'working' || t.state === 'waiting') {
        const members = new Map(t.members.filter((m) => !m.binding).map((m) => [m.id, m]))
        const r = t.skillReview
        if (r && t.state === 'working') {
          const pending = r.exchanges?.find((row) => row.includes(null))
          r.agents.forEach((agent, i) => {
            if (r.phase === 'cross' ? (pending ? !pending[i] : i === 0) : !r.opinions[i])
              activity.push({ host: r.targets?.[i]?.name ?? r.nodeName, agent, stage: 'accepted' })
          })
        }
        for (const run of s.runs(t.id).reverse()) {
          const member = members.get(run.memberId)
          if (!member || run.revision !== t.revision) continue
          members.delete(member.id)
          if (run.stage === 'completed' || run.stage === 'stopped') continue
          activity.push({
            host: member.nodeName,
            agent: member.agent,
            name: member.bot?.name ?? member.action?.id,
            stage: run.stage,
            reason: run.reason?.slice(0, 180),
          })
        }
      }
      return {
        id: t.id,
        activity,
        files: t.artifacts
          .map(({ id, name, size, kind, revision }) => ({ id, name, size, kind, revision }))
          .reverse(),
        summary: t.state === 'review' ? t.proposal?.summary.slice(0, 240) : undefined,
      }
    })
}
