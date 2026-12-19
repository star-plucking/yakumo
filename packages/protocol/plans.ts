import type { Agent } from './index.ts'

export type PlanTarget = {
  nodeId: string
  workspaceId: string
  agent: Agent
  shareId?: string
  botId?: string
  dutyHash?: string
  owner: string
  label: string
  version: number
}

export type PlanStep = {
  reworks?: number
  checked?: string
  autoAccepted?: boolean
  goal: string
  criteria: string
  dependsOn: number[]
  kind: 'task' | 'decision'
  state: 'pending' | 'active' | 'waiting' | 'review' | 'decision' | 'blocked' | 'done'
  options?: string[]
  target?: PlanTarget
  answer?: string
  taskId?: string
  taskRevision?: number
  leadId?: string
  note?: string
  summary?: string
  evidence?: { id: string; name: string; sha256: string }[]
}
export type Plan = {
  spec?: import('./coordination.ts').GoalSpec
  core?: string
  autonomous?: boolean
  budget?: number
  started?: number
  history?: import('../coordination-core/types.ts').Snapshot[]
  id: string
  owner: string
  goal: string
  project: string
  teamId?: string
  version: number
  state: 'draft' | 'running' | 'paused' | 'done' | 'cancelled'
  steps: PlanStep[]
  updated: number
}
