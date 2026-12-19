import type { Agent } from './index.ts'
import type { Bundle, Question, Snapshot, Source } from '../coordination-core/types.ts'

export type GoalSpec = {
  goal: string
  criteria: string
  answers: { question: string; answer: string }[]
  pending?: Question & { id: string }
  initial?: boolean
  attachments?: string[]
}
export type ModelTarget = { nodeId: string; agent: Agent; version: number }
export type ModelResult = { text: string; tokens?: number }
export type Ask = (
  target: ModelTarget,
  prompt: string,
  signal: AbortSignal,
  web?: boolean,
) => Promise<ModelResult>
export type Sample = {
  taskId?: string
  id: string
  time: number
  issues: string[]
  history: Snapshot[]
  interventions: number
  revisions: number
  calls: number
  tokens?: number
  elapsed: number
  completed: boolean
}
export type Settings = {
  enabled: boolean
  target?: ModelTarget
  daily: number
  attempts: number
  active: string
  since: number
}
export type Measurement = {
  score: number
  report: string
  citations: number[]
  calls: number
  tokens?: number
  elapsed: number
}
export type Candidate = {
  id: string
  parent: string
  files: Bundle
  change: string
  hypothesis: string
  created: number
  state: 'testing' | 'failed' | 'ready' | 'published' | 'rejected'
  reason?: string
  published?: number
  replay?: number
  checks?: string[]
  baseline?: Measurement
  result?: Measurement
}
export type Experiment = {
  id: string
  owner: string
  goal: string
  parent: string
  started: number
  automatic: boolean
  samples: string[]
  state: 'queued' | 'running' | 'ready' | 'failed' | 'cancelled' | 'published' | 'rejected'
  stage: string
  candidates: Candidate[]
}
export type LabView = {
  settings: Settings
  runs: Experiment[]
  samples: Sample[]
  factory: string
  versions: { id: string; parent?: string; published?: number; modules: string[] }[]
}
export type Evidence = Source & { sha256: string; collected: number }
export type Research = {
  id: string
  goal: string
  publicQuery: string
  sources: Evidence[]
  agents: ModelTarget[]
  core: string
  state: 'running' | 'review' | 'failed' | 'accepted' | 'cancelled'
  stage: string
  opinions: string[]
  report?: string
  error?: string
  created: number
  calls: number
  tokens?: number
}
