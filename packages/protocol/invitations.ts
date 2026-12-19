import type { Agent } from './index.ts'

export type Invitation = {
  id: string
  owner: string
  person: string
  scope: 'room' | 'project' | 'team'
  target: string
  label: string
  expires: number
}

export type RecentAgent = {
  teamId?: string
  project: string
  nodeId: string
  workspaceId: string
  agent: Agent
  shareId?: string
  botId?: string
  session?: boolean
}

export type InvitationDirectory = {
  recentPeople: string[]
  recentAgents: RecentAgent[]
  invitations: Invitation[]
}
