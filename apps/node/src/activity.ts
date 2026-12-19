import { randomBytes } from 'node:crypto'
import { relative, resolve } from 'node:path'
import {
  safeFile,
  commandName,
  toolName,
  addUsage,
  type ActivityFrame,
  type Progress,
  type Operation,
} from '../../../packages/protocol/activity.ts'

export type DriverHook = (name: string, info?: string, activity?: ActivityFrame) => void
export type ImageInput = { path: string; mimeType: string }

const id = () => randomBytes(6).toString('hex')
export function fileActivity(kind: 'attach' | 'snapshot' | 'patch', paths: string[]): ActivityFrame {
  return { steps: paths.map((path) => ({ id: id(), kind, target: safeFile(path), state: 'done' })) }
}

// Fold the native formats into short, validated metadata on the execution node.
export function capture(cwd: string, hook: DriverHook) {
  const active = new Map<string, Progress[]>()
  let lastUsage = -1
  function send(frame: ActivityFrame) {
    hook('activity', undefined, frame)
  }
  function target(path: unknown) {
    if (typeof path !== 'string' || !path) return
    return safeFile(relative(cwd, resolve(cwd, path)))
  }
  function start(kind: Operation, target?: string): Progress {
    return { id: id(), kind, target, state: 'running' }
  }
  function tool(ref: string, steps: Progress[], state: Progress['state']) {
    if (!ref) return
    const existing = active.get(ref)
    if (state === 'running' && existing) return
    const items = existing ?? steps
    if (!items.length) return
    if (state === 'running') active.set(ref, items)
    else active.delete(ref)
    send({ steps: items.map((x) => ({ ...x, state })) })
  }
  function classify(name: string, input: any = {}, path?: string) {
    const file = target(path ?? input?.file_path ?? input?.path)
    switch (name?.toLowerCase()) {
      case 'read':
      case 'readfile':
      case 'view_image':
        return start('read', file)
      case 'edit':
      case 'write':
      case 'multiedit':
      case 'delete':
      case 'move':
        return start('write', file)
      case 'grep':
      case 'glob':
      case 'search':
        return start('search', file)
      case 'execute':
      case 'bash':
        return start('command', commandName(input?.command))
      default:
        return start('tool', toolName(name))
    }
  }
  function usage(input: number, output: number, total: number) {
    if ([input, output, total].every((n) => Number.isSafeInteger(n) && n >= 0))
      send({ tokens: { input, output, total } })
  }
  function codex(method: string, p: any) {
    if (method === 'thread/tokenUsage/updated') {
      const total = p.tokenUsage?.total?.totalTokens
      const delta = p.tokenUsage?.last
      if (delta && typeof total === 'number' && total !== lastUsage) {
        lastUsage = total
        usage(delta.inputTokens, delta.outputTokens, delta.totalTokens)
      }
      return
    }
    if (method !== 'item/started' && method !== 'item/completed') return
    const item = p.item
    const state =
      method === 'item/started'
        ? 'running'
        : item.status === 'failed' ||
            item.status === 'declined' ||
            item.success === false ||
            item.exitCode > 0
          ? 'failed'
          : 'done'
    const entries: Progress[] = []
    switch (item.type) {
      case 'commandExecution':
        for (const action of item.commandActions ?? []) {
          if (action.type === 'read') entries.push(start('read', target(action.path)))
          if (action.type === 'search' || action.type === 'listFiles')
            entries.push(start('search', target(action.path)))
        }
        if (!entries.length) entries.push(start('command', commandName(item.command)))
        break
      case 'fileChange':
        for (const change of item.changes) entries.push(start('write', target(change.path)))
        break
      case 'mcpToolCall':
      case 'dynamicToolCall':
        entries.push(start('tool', toolName(item.tool)))
        break
      case 'imageView':
        entries.push(start('read', target(item.path)))
        break
      case 'webSearch':
        entries.push(start('search'))
        break
    }
    tool(item.id, entries.slice(0, 40), state)
  }
  function acp(update: any) {
    if (update.sessionUpdate === 'usage_update') {
      if (Number.isSafeInteger(update.used) && Number.isSafeInteger(update.size))
        send({ context: { used: update.used, size: update.size } })
    }
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const state =
        update.status === 'completed' ? 'done' : update.status === 'failed' ? 'failed' : 'running'
      tool(
        update.toolCallId,
        [
          classify(
            update.kind === 'other' ? update.title : update.kind,
            update.rawInput,
            update.locations?.[0]?.path,
          ),
        ],
        state,
      )
    }
  }
  function acpResult(result: any) {
    const u = result.usage
    if (u)
      usage(
        u.inputTokens + (u.cachedReadTokens ?? 0) + (u.cachedWriteTokens ?? 0),
        u.outputTokens,
        u.totalTokens,
      )
  }
  function claude(event: any) {
    if (event.type === 'assistant' || event.type === 'user') {
      const content = event.message?.content
      if (!Array.isArray(content)) return
      for (const part of content) {
        if (part.type === 'tool_use') tool(part.id, [classify(part.name, part.input)], 'running')
        if (part.type === 'tool_result') tool(part.tool_use_id, [], part.is_error ? 'failed' : 'done')
      }
    }
    if (event.type === 'result' && event.usage) {
      const u = event.usage
      const input =
        u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)
      usage(input, u.output_tokens, input + u.output_tokens)
    }
  }
  return { codex, acp, acpResult, claude, clear: () => active.clear() }
}

// A burst of updates should not cause a full room refresh per tool.
export function activityBuffer(emit: (frame: ActivityFrame) => void) {
  let frame: ActivityFrame = {}
  let timer: NodeJS.Timeout | undefined
  function flush() {
    clearTimeout(timer)
    timer = undefined
    if (frame.steps || frame.context || frame.tokens) emit(frame)
    frame = {}
  }
  function add(data: ActivityFrame) {
    if (data.tokens) frame.tokens = addUsage(frame.tokens, data.tokens)
    if (data.context) frame.context = data.context
    for (const step of data.steps ?? []) {
      const steps = (frame.steps ??= [])
      const existing = steps.find((x) => x.id === step.id)
      if (existing) existing.state = step.state
      else steps.push(step)
      if (steps.length === 64) flush()
    }
    timer ??= setTimeout(flush, 300)
  }
  return { add, flush }
}
