import type { Artifact, Member, Stage } from './index.ts'

export type ProjectRoom = {
  id: string
  activity: {
    host: string
    agent: Member['agent']
    name?: string
    stage: Stage
    reason?: string
  }[]
  files: Pick<Artifact, 'id' | 'name' | 'kind' | 'size' | 'revision'>[]
  summary?: string
}
