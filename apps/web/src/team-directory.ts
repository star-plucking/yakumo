import type { Team } from '../../../packages/protocol/index.ts'
import { targetName } from './catalog.ts'

export function teamFolders(team: Team, project = '', query = '') {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  const shares = team.targets.filter((t) => t.teamId === team.id && (!project || t.project === project))
  const byProject = Map.groupBy(shares, (t) => t.project)
  return [...byProject].flatMap(([name, agents]) => {
    const grouped = Map.groupBy(agents, (t) => JSON.stringify([t.owner, t.nodeId, t.workspaceId]))
    const folders = [...grouped].flatMap(([key, targets]) => {
      const first = targets[0]
      const { owner, nodeName, alias } = first
      const labels = [name, owner, nodeName, alias, ...targets.map(targetName)].join(' ').toLowerCase()
      if (!terms.every((term) => labels.includes(term))) return []
      const count = targets.filter((x) => !x.blocked).length
      return [{ key, owner, nodeName, alias, targets, count }]
    })
    return folders.length ? [{ project: name, folders }] : []
  })
}
