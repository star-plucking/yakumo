export const agents = ['codex', 'dsh', 'antigravity', 'zcode', 'claude'] as const
export type Agent = (typeof agents)[number]
export type Action = { id: string; version: string; workspaceId: string }
export type Memory = { label: string; value: string; updated: number }
export type Runtime = { kind: Agent; version: string; delivery: string; blocked?: string }
export type Placement = 'auto' | 'worktree' | 'queue'
export type Workspace = {
  id: string
  project: string
  alias: string
  base: string
  dirty?: boolean
  lastAgent?: Agent
  missing?: boolean
  activeTask?: string
}
export type WorkInfo = { mode: 'current' | 'worktree' | 'patch'; base: string; dirty: boolean }
export type Share = {
  online?: boolean
  id: string
  taskId: string
  nodeId: string
  owner: string
  alias: string
  version: number
}
export type FileEntry = { name: string; directory: boolean; size: number; modified: number }
export type LocalLink = { nodeId: string; workspaceId?: string }
export type AgentGrant = {
  id: string
  taskId: string
  memberId: string
  workspaceId: string
  nodeId: string
  agent: Agent
  owner: string
  principal: string
  version: number
}
export type Worktree = {
  id: string
  taskId: string
  base: string
  alias: string
  dirty: boolean
  active: boolean
}
export type Bot = {
  agent: Agent
  id: string
  name: string
  duty: string
  nodeId: string
  workspaceId: string
}
export type Identity = Pick<Bot, 'id' | 'name' | 'duty'> & {
  agent?: Agent
  temporary?: boolean
  sourceBotId?: string
}
export type Fork = { name: string; goal: string }
export type NativeSkill = {
  id: string
  workspaceId: string
  name: string
  label: string
  source: 'project' | 'plugin' | 'system' | 'user'
  provider: Agent | 'common'
}
export type NativeRef = Pick<NativeSkill, 'id' | 'name' | 'label'>
export type ChatGrant = { id: string; since: number; version: number; inherited?: boolean }
export type ChatExecution = { by: string; scope: 'once' | 'room'; grantId?: string }
export function approvedTurn(t: Task, m: Member, cmd: Command) {
  const exec = cmd.execution
  if (!exec) return true
  return (
    !!t.discussion &&
    !m.binding &&
    m.role === 'peer' &&
    cmd.role === 'peer' &&
    exec.by === (m.sponsor ?? t.owner) &&
    (cmd.sourceSeq ?? 0) > (m.revokedThrough ?? 0) &&
    (exec.scope === 'once' ||
      (exec.scope === 'room' &&
        !!m.chatGrant &&
        m.chatGrant.version === cmd.policyVersion &&
        m.chatGrant.id === exec.grantId &&
        cmd.sourceSeq! > m.chatGrant.since))
  )
}
export type Device = {
  remoteReview?: boolean
  consult?: boolean
  chatFiles?: boolean
  chatPermissions?: boolean
  nativeSkills?: NativeSkill[]
  nativeError?: string
  reviewCapable?: boolean
  projectReview?: boolean
  groupRouting?: boolean
  identities?: boolean
  multiAgent?: boolean
  teamSharing?: boolean
  paused?: boolean
  id: string
  name: string
  version: number
  online: boolean
  enabled: boolean
  revokedAt?: number
  manager?: Agent
  actions?: Action[]
  runtimes: Runtime[]
  workspaces: Workspace[]
}
export type TeamShare = {
  botId?: string
  allowForks?: boolean
  id: string
  teamId: string
  owner: string
  nodeId: string
  workspaceId: string
  agent: Agent
  project: string
  localProject: string
  mode: 'peer' | 'work'
  version: number
}
export type TeamTarget = {
  identityId?: string
  chatFiles?: boolean
  chatPermissions?: boolean
  nativeSkills?: NativeSkill[]
  reviewCapable?: boolean
  projectReview?: boolean
  botId?: string
  botName?: string
  allowForks?: boolean
  identities?: boolean
  multiAgent?: boolean
  shareId: string
  teamId: string
  owner: string
  nodeId: string
  nodeName: string
  workspaceId: string
  alias: string
  project: string
  agent: Agent
  delivery: string
  mode: TeamShare['mode']
  blocked?: string
  base: string
  dirty?: boolean
}
export type Team = {
  id: string
  name: string
  creator: string
  people: string[]
  projects: string[]
  targets: TeamTarget[]
}
export type Member = {
  chatGrant?: ChatGrant
  chatDenied?: boolean
  revokedThrough?: number
  nativeSkills?: NativeRef[]
  desktop?: boolean
  bot?: Identity
  shareId?: string
  placement?: Placement
  grant?: AgentGrant
  sponsor?: string
  offered?: boolean
  localProject?: string
  id: string
  nodeId: string
  nodeName: string
  agent: Agent | 'action'
  workspaceId: string
  role: 'lead' | 'worker' | 'peer'
  binding?: 'joined' | 'retired'
  action?: Action
  delivery: string
}
export type Artifact = {
  mimeType?: string
  id: string
  name: string
  kind: 'file' | 'patch' | 'report'
  sha256: string
  size: number
  runId: string
  memberId: string
  revision: number
  base: string
  inputs: string[]
}
export type Assignment = {
  batch?: string
  id: string
  memberId: string
  from: string
  goal: string
  inputs: string[]
  revision: number
  result?: string
  outputs?: string[]
}
export type Moderator = {
  id: string
  owner: string
  nodeId: string
  version: number
  includeShared: boolean
  pending: number[]
}
export type GroupRequest = {
  project: string
  topic: string
  current: { sender: string; text: string; images?: number; files?: number }
  history: { from: string; text: string }[]
  candidates: {
    number: number
    owner: string
    agent: string
    name: string
    host: string
    duty: string
    joined: boolean
    vision?: boolean
    canExecute?: boolean
    nativeSkills?: string[]
  }[]
}
export type GroupDecision = { picks: number[]; note: string }
export type Skill = {
  disabled?: boolean
  source?: { taskId: string; revision: number; seq: number }
  id: string
  name: string
  summary: string
  instructions: string
  version: number
  author: string
  teamId?: string
  builtin?: boolean
}
export type ProjectSnapshot = {
  nodeId: string
  workspaceId: string
  label: string
  version: number
  digest: string
  count: number
  bytes: number
  skipped: number
  base: string
  dirty: boolean
}
export type ReviewRead = { path: string; start: number; end: number; sha256: string }
export type ReviewWindow = { path: string; start: number; code: string }
export type ReviewSource = { path: string; id: string; sha256: string; lines: number }
export type Finding = {
  id: string
  severity: '高' | '中' | '低'
  title: string
  file: string
  line: number
  excerpt: string
  evidence: string
  suggestion: string
  verify: string
}
export type Assessment = { id: string; vote: '认可' | '反驳' | '存疑'; reason: string }
export type ReviewTurn = {
  reads?: ReviewRead[]
  round: number
  memberId: string
  summary: string
  findings: Finding[]
  checks: Assessment[]
  questions: { to: number; text: string }[]
}
export type Review = {
  project?: ProjectSnapshot
  round: number
  total: number
  phase: 'independent' | 'cross' | 'report' | 'patch'
  files: ReviewSource[]
  digest: string
  turns: ReviewTurn[]
  questions: { round: number; text: string }[]
  pending: { memberId: string; runId: string; error?: string; reads?: ReviewRead[] }[]
  reportId?: string
  patch?: { memberId: string; issues: string[]; request: string; artifactId?: string }
  sourceTask?: string
}
export function reviewedPaths(review: Review) {
  return [
    ...new Set([...review.turns, ...review.pending].flatMap((x) => x.reads?.map((f) => f.path) ?? [])),
  ].sort()
}
export function findings(review: Review) {
  return review.turns
    .flatMap((t) => t.findings.map((f) => ({ ...f, memberId: t.memberId, round: t.round })))
    .sort((a, b) => '高中低'.indexOf(a.severity) - '高中低'.indexOf(b.severity))
}
export function verdict(review: Review, id: string) {
  const votes = review.turns
    .filter((t) => t.round === review.round)
    .flatMap((t) => t.checks.filter((x) => x.id === id))
  if (!votes.length || votes.length !== review.turns.filter((t) => t.round === 1).length) return '待核实'
  if (votes.every((x) => x.vote === '认可')) return '一致认可'
  if (votes.every((x) => x.vote === '反驳')) return '一致反驳'
  if (votes.some((x) => x.vote === '反驳')) return '有分歧'
  return '待核实'
}
export type Task = {
  skillReview?: import('./skill-review.ts').SkillReview
  core?: string
  spec?: import('./coordination.ts').GoalSpec
  planId?: string
  awaitingFirstMessage?: boolean
  createdAt?: number
  pendingForks?: Fork[]
  origin?: { taskId: string; seq: number }
  skills?: Skill[]
  review?: Review
  moderator?: Moderator
  teamId?: string
  discussion?: boolean
  general?: boolean
  contextAfter?: number
  parent?: string
  id: string
  owner: string
  goal: string
  criteria: string
  project: string
  revision: number
  state: 'working' | 'waiting' | 'review' | 'done' | 'stopping' | 'cancelled'
  members: Member[]
  assignments: Assignment[]
  artifacts: Artifact[]
  proposal?: { summary: string; revision: number; artifacts: string[] }
  seq: number
}
export type Command = {
  observe?: boolean
  attachments?: Artifact[]
  execution?: ChatExecution
  nativeSkills?: NativeRef[]
  skills?: Skill[]
  review?: { round: number; patch: boolean }
  bot?: Identity
  team?: { id: string; shareId: string; project: string }
  placement?: Placement
  grant?: AgentGrant
  base?: string
  general?: boolean
  action?: Action
  sourceSeq?: number
  type: 'run.start' | 'run.stop'
  commandId: string
  runId: string
  taskId: string
  memberId: string
  principalId: string
  nodeId: string
  workspaceId: string
  project: string
  agent: Agent | 'action'
  policyVersion: number
  revision: number
  prompt: string
  inputs: Artifact[]
  depth: number
  assignmentId?: string
  steer: boolean
  role: Member['role']
}
export type Stage =
  'queued' | 'received' | 'pending' | 'accepted' | 'completed' | 'failed' | 'stopped' | 'unknown'
export type Receipt = {
  activity?: import('./activity.ts').ActivityFrame
  work?: WorkInfo
  id: string
  commandId: string
  exitCode?: number
  stage?: Stage
  text?: string
  access?: { verification: string; source: string; nativeMode?: string; approvalPolicy?: string }
}
export type Run = {
  observe?: boolean
  activity?: import('./activity.ts').RunActivity
  sourceSeq?: number
  execution?: ChatExecution
  nativeSkills?: NativeRef[]
  work?: WorkInfo
  id: string
  memberId: string
  exitCode?: number
  stage: Stage
  revision: number
  access?: Receipt['access']
  reason?: string
  assignmentId?: string
}
export type RoomEvent = {
  replyTo?: number
  editOf?: number
  attachments?: string[]
  parallel?: { id: string; instruction: string }[]
  executor?: string
  automated?: boolean
  discussionOnly?: boolean
  nativePicks?: Record<string, NativeRef[]>
  execution?: ChatExecution
  targets?: string[]
  mentions?: string[]
  everyone?: boolean
  sourceSeq?: number
  seq: number
  time: number
  kind: string
  actor: string
  text: string
  revision: number
  runId?: string
  artifactId?: string
  link?: string
  target?: string
}
export type Knowledge = {
  label: string
  value: string
  version: string
  updated: number
  author: string
  nodeId: string
  workspaceId: string
  source: string
}
export type Room = {
  participants: string[]
  unreadMentions: number[]
  moderatorOnline?: boolean
  folders?: Share[]
  proposals?: Proposal[]
  people?: { person: string; scope: 'room' | 'project' }[]
  projectAccess?: boolean
  knowledge?: Knowledge[]
  memories?: Memory[]
  task: Task
  events: RoomEvent[]
  runs: Run[]
}
export const terminal = (stage: Stage) => ['completed', 'failed', 'stopped'].includes(stage)
export const chunkSize = 1024 * 1024
export type FileInfo = Pick<Artifact, 'name' | 'size' | 'kind' | 'sha256' | 'base'>
export type Upload = { id: string; offset: number; artifact?: Artifact }
export type Proposal = {
  id: string
  shareId: string
  author: string
  path: string
  base: string
  before: string
  text: string
  status: 'pending' | 'applied' | 'rejected'
  result?: string
}

export function canAsk(t: Task, m: Member, by: string) {
  return (
    m.binding !== 'retired' &&
    m.agent !== 'action' &&
    (by === (m.sponsor ?? t.owner) ||
      !!m.offered ||
      m.grant?.principal === by ||
      !!(t.teamId && by === t.owner))
  )
}
