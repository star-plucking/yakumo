export type LearningEntry = {
  id: string
  taskId: string
  revision: number
  seq: number
  project: string
  owner: string
  teamId?: string
  createdAt: number
  kind: 'memory' | 'skill'
  version: number
  name: string
  summary: string
  body: string
  evidence: string[]
  status: 'pending' | 'published' | 'rejected' | 'withdrawn'
  reviewedBy?: string
  reviewedAt?: number
  published?: { id: string; version: string | number }
}

export type LearningView = LearningEntry & {
  canPublish: boolean
  availability?: 'current' | 'changed' | 'removed' | 'disabled'
}
