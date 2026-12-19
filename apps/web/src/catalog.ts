import type { InvitationDirectory } from '../../../packages/protocol/invitations.ts'
import type { Skill, Bot, Member, Task, Team, Device, Agent } from '../../../packages/protocol/index.ts'
export const names = {
  codex: 'Codex',
  dsh: 'DeepSeek Harness',
  claude: 'Claude Code',
  zcode: 'Z Code',
  antigravity: 'Antigravity',
  action: '登记动作',
}
export type Home = Partial<InvitationDirectory> & {
  defaultExecution?: boolean
  local?: { nodeId: string; workspaceId?: string }
  owner: string
  devices: Device[]
  teams: Team[]
  bots: Bot[]
  skills: Skill[]
  generalId: string
  sharedProjects: { owner: string; project: string }[]
  tasks: (Pick<
    Task,
    | 'id'
    | 'goal'
    | 'project'
    | 'state'
    | 'revision'
    | 'discussion'
    | 'owner'
    | 'teamId'
    | 'awaitingFirstMessage'
  > & {
    archivedAt?: number
    title?: string
    pinnedAt?: number
    notice?: { seq: number; time: number; kind: string }
    isReview: boolean
    isSkillReview?: boolean
    mentionCount: number
    preview: string
    updated: number
    participants: string[]
  })[]
}

export type ArchiveThread = (id: string, archived: boolean) => void
export type Act = (args: object) => Promise<boolean>
export type Run = (fn: () => Promise<void>) => Promise<boolean>
export const managerOf = (home: Home) =>
  home.devices.find((d) => d.manager && d.online && !d.paused) ??
  home.devices.find((d) => d.manager && d.enabled)

export type Target = {
  agent: Member['agent']
  nodeId: string
  workspaceId: string
  project: string
  nodeName: string
  alias: string
  owner: string
  teamId?: string
  shareId?: string
  botId?: string
  botName?: string
  canFork?: boolean
  chatPermissions?: boolean
  nativeSkills?: Device['nativeSkills']
  reviewCapable?: boolean
  projectReview?: boolean
  blocked?: string
  base: string
  dirty?: boolean
  lastAgent?: Agent
  actionId?: string
  version?: string
  activeTask?: string
}
type Picked = Pick<
  Target,
  'project' | 'nodeId' | 'workspaceId' | 'agent' | 'shareId' | 'botId' | 'version' | 'actionId'
>
export type Draft = {
  text: string
  targets: string[]
  reply?: number
  only: boolean
  once: string[]
  native: Record<string, string[]>
  plan: string
  assign: Record<string, string>
  files: File[]
}
export type Selection = {
  notebook?: string
  archiveKey?: string
  teamId: string
  target?: Picked
  project?: string
  message?: { taskId: string; seq: number; text: string; attachments?: string[] }
}
export type Navigate = (page: string, preset?: Selection) => void
export function targetKey(x: Picked) {
  return x.shareId ?? [x.nodeId, x.workspaceId, x.agent, x.botId, x.actionId, x.version].join('/')
}
export function targetName(x: Pick<Target, 'agent' | 'botName'>) {
  return x.botName ? x.botName + ' · ' + names[x.agent] : names[x.agent]
}
export const memberName = (m: Member) => (m.desktop ? 'Claude Desktop' : (m.bot?.name ?? names[m.agent]))
export const hostLabel = (x: Target) => (x.teamId ? x.owner + ' · ' : '') + x.nodeName + ' / ' + x.alias
export function targets(home: Home, teamId?: string, work = false): Target[] {
  if (teamId)
    return (home.teams.find((t) => t.id === teamId)?.targets ?? []).map((x) => ({
      ...x,
      canFork: x.agent === 'codex' && x.multiAgent && (x.owner === home.owner || x.allowForks),
      blocked: x.blocked || (work && x.mode === 'peer' ? '仅交流' : undefined),
    }))
  const result: Target[] = []
  for (const d of home.devices.filter((x) => x.enabled && x.online && !x.paused))
    for (const w of d.workspaces.filter((x) => !x.missing)) {
      const base = { ...w, workspaceId: w.id, nodeId: d.id, nodeName: d.name, owner: home.owner }
      for (const r of d.runtimes) {
        const item = {
          ...base,
          agent: r.kind,
          chatPermissions: d.chatPermissions,
          nativeSkills: d.nativeSkills?.filter((sk) => sk.workspaceId === w.id),
          reviewCapable: d.reviewCapable,
          projectReview: d.projectReview,
          blocked: r.blocked,
          canFork: r.kind === 'codex' && d.multiAgent,
        }
        result.push(item)
        if (item.canFork || d.identities)
          for (const b of home.bots.filter(
            (b) => b.agent === r.kind && b.nodeId === d.id && b.workspaceId === w.id,
          )) {
            result.push({ ...item, botId: b.id, botName: b.name })
          }
      }
      for (const a of d.actions ?? [])
        if (a.workspaceId === w.id)
          result.push({ ...base, agent: 'action', actionId: a.id, version: a.version })
    }
  return result
}
export function sameTarget(x: Target, m: Member) {
  return (
    !m.bot?.temporary &&
    x.nodeId === m.nodeId &&
    x.agent === m.agent &&
    x.workspaceId === m.workspaceId &&
    x.botId === m.bot?.id
  )
}

export function recentTargets(
  home: Pick<Home, 'recentAgents'>,
  teamId: string | undefined,
  project: string,
  list: Target[],
  session = false,
) {
  const available = new Map(
    list.filter((x) => !x.blocked && x.agent !== 'action').map((t) => [targetKey(t), t]),
  )
  return (home.recentAgents ?? []).flatMap((x) => {
    if (x.teamId !== (teamId || undefined) || x.project !== project || !!x.session !== session) return []
    const t = available.get(targetKey(x))
    return t ? [t] : []
  })
}

export function chatRoster(
  home: Pick<Home, 'recentAgents'>,
  teamId: string | undefined,
  project: string,
  list: Target[],
  query: string,
) {
  const recent = recentTargets(home, teamId, project, list)
  const keys = new Set(recent.map(targetKey))
  const rest = list.filter((x) => !keys.has(targetKey(x)))
  const all = [...recent, ...rest.filter((x) => !x.blocked), ...rest.filter((x) => x.blocked)]
  const words = query.toLowerCase().trim().split(/\s+/)
  const rows = all.filter((x) => {
    const label = (targetName(x) + ' ' + hostLabel(x)).toLowerCase()
    return words.every((w) => label.includes(w))
  })
  return { rows, keys }
}
