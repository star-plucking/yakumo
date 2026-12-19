import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { capture, type DriverHook, type ImageInput } from './activity.ts'
import { spawnSync } from 'node:child_process'
import { connect } from './rpc.ts'
import { bridge, type Tool, type ToolCall } from './mcp.ts'

import { printSession, program } from './print-driver.ts'
import type { Agent } from '../../../packages/protocol/index.ts'
export type Kind = Agent
export function probe(kind: Kind) {
  const cli = program(kind)
  const result = spawnSync(cli.bin, [...cli.args, '--version'], {
    env: cli.env,
    encoding: 'utf8',
    timeout: 15000,
  })
  const version = result.stdout?.trim() || '未检测到版本'
  let blocked: string | undefined
  if (result.status !== 0) blocked = '客户端不可用'
  else if (kind === 'antigravity') {
    const account = spawnSync(cli.bin, ['usage', '--json'], { encoding: 'utf8', timeout: 8000 })
    if (/please sign in|authentication required/i.test(account.stderr)) blocked = '待登录'
  }
  return { kind, version, blocked, delivery: kind === 'codex' ? 'steer' : 'queue' }
}
type Access = {
  requested: 'full'
  verification: 'confirmed' | 'limited' | 'requested'
  source: string
  nativeMode?: string
  approvalPolicy?: string
}
type Hook = DriverHook

export async function openSession(
  kind: Kind,
  cwd: string,
  tools: Tool[],
  call: ToolCall,
  hook: Hook = () => {},
  resume = '',
  stateDir = cwd,
  review = false,
  discussion = false,
  web?: boolean,
) {
  const limited = review || discussion
  const mcp = await bridge(tools, call)
  if (kind === 'claude' || kind === 'zcode')
    return printSession(kind, cwd, mcp, hook, resume, stateDir, review, discussion)
  const activity = capture(cwd, hook)
  const codex = kind === 'codex'
  let supportsImages = codex
  const agy = kind === 'antigravity'
  const method = codex
    ? resume
      ? 'thread/resume'
      : 'thread/start'
    : resume
      ? 'session/resume'
      : 'session/new'
  let nativeId: string
  let access: Access
  let active = false
  let turnId: string | undefined
  let output = ''
  let result = Promise.withResolvers<string>()
  const rpc = connect(
    program(kind).bin,
    codex
      ? ['app-server']
      : agy
        ? ['acp', limited ? '--sandbox' : '--dangerously-skip-permissions']
        : [
            '--profile',
            'acp',
            ...(limited ? ['--patch', join(import.meta.dirname, 'moderator.yml')] : []),
          ],
    cwd,
    (method, p) => {
      if (!active) return
      if (codex && p?.threadId === nativeId) {
        if (method !== 'thread/tokenUsage/updated' || p.turnId === turnId) activity.codex(method, p)
        if (method === 'item/completed' && p.item.type === 'agentMessage') {
          output = p.item.text
          hook('item/completed', 'agentMessage')
        }
        if (method === 'turn/completed' && p.turn.id === turnId) {
          hook('turn/completed', p.turn.status)
          if (p.turn.status === 'completed') result.resolve(output)
          else result.reject(new Error(p.turn.error?.message ?? p.turn.status))
        }
      }
      if (method === 'session/update' && p.sessionId === nativeId) {
        const u = p.update
        activity.acp(u)
        hook('session/update', u.sessionUpdate)
        if (u.sessionUpdate === 'agent_message_chunk') output += u.content.text
      }
    },
    limited ? 'read-only' : 'danger-full-access',
  )
  const clientInfo = { name: 'collab', version: '0.7.1' }
  try {
    const hello = await rpc.request(
      'initialize',
      codex ? { clientInfo } : { clientInfo, protocolVersion: 1, clientCapabilities: {} },
    )
    hook('initialize')
    if (codex) {
      rpc.notify('initialized', {})
      const r = await rpc.request(method, {
        cwd,
        sandbox: limited ? 'read-only' : 'danger-full-access',
        approvalPolicy: 'never',
        ...(resume ? { threadId: resume, excludeTurns: true } : { ephemeral: review }),
        config: {
          mcp_servers: review ? {} : { collab: mcp.config },
          ...(web !== undefined
            ? { web_search: web ? 'live' : 'disabled', model_reasoning_effort: 'medium' }
            : {}),
          ...(limited ? { features: { shell_tool: false } } : {}),
        },
      })
      nativeId = r.thread.id
      const nativeMode = r.sandbox.type
      const approvalPolicy = r.approvalPolicy
      access = {
        requested: 'full',
        nativeMode,
        approvalPolicy,
        source: method,
        verification:
          nativeMode === 'dangerFullAccess' && approvalPolicy === 'never' ? 'confirmed' : 'limited',
      }
    } else {
      supportsImages = hello.agentCapabilities?.promptCapabilities?.image === true
      const r = await rpc.request(method, {
        ...(resume ? { sessionId: resume } : {}),
        cwd,
        mcpServers: review ? [] : [{ name: 'collab', ...mcp.config, env: [] }],
      })
      nativeId = resume || r.sessionId
      access = {
        requested: 'full',
        source: agy ? (limited ? '--sandbox' : '--dangerously-skip-permissions') : 'DSH_PERMISSION_MODE',
        verification: limited ? 'limited' : 'requested',
      }
    }
    if (!nativeId || (resume && nativeId !== resume)) throw new Error('客户端返回的会话不匹配')
    hook(method)
  } catch (e) {
    await rpc.close()
    await mcp.close()
    throw e
  }
  rpc.exited.then((status) => {
    if (active && codex && turnId)
      result.reject(new Error('codex exited: ' + (status.signal ?? status.code)))
  })
  const input = (text: string) => [{ type: 'text', text }]
  async function send(
    text: string,
    skills: { type: 'skill'; name: string; path: string }[] = [],
    images: ImageInput[] = [],
  ) {
    if (images.length && !supportsImages)
      throw Error(
        (agy ? 'Antigravity' : 'DeepSeek Harness') + ' 当前客户端未声明支持图片，请改用支持图片的成员',
      )
    if (active) throw new Error('Session busy')
    active = true
    output = ''
    activity.clear()
    try {
      if (codex) {
        result = Promise.withResolvers()
        const r = await rpc.request('turn/start', {
          threadId: nativeId,
          input: [
            ...input(text),
            ...skills,
            ...images.map(({ path }) => ({ type: 'localImage', path })),
          ],
        })
        turnId = r.turn.id
        hook('turn/start', r.turn.status)
        return await result.promise
      }
      hook('session/prompt')
      const prompt = [
        ...input(text),
        ...images.map(({ path, mimeType }) => ({
          type: 'image',
          data: readFileSync(path).toString('base64'),
          mimeType,
        })),
      ]
      const r = await rpc.request('session/prompt', { sessionId: nativeId, prompt })
      activity.acpResult(r)
      hook('session/prompt/result', r.stopReason)
      if (r.stopReason !== 'end_turn') throw new Error(r.stopReason)
      return output
    } finally {
      active = false
      turnId = undefined
    }
  }
  async function steer(text: string) {
    if (!turnId) throw new Error('No active Codex turn')
    const expectedTurnId = turnId
    const r = await rpc.request('turn/steer', { threadId: nativeId, expectedTurnId, input: input(text) })
    if (r.turnId !== expectedTurnId) throw new Error('Unexpected turn')
    hook('turn/steer')
  }
  async function interrupt() {
    if (!active) return
    if (codex) await rpc.request('turn/interrupt', { threadId: nativeId, turnId })
    else rpc.notify('session/cancel', { sessionId: nativeId })
  }
  let exited = false
  rpc.exited.then(() => {
    exited = true
  })
  async function close() {
    try {
      if (!exited) {
        if (codex)
          hook(
            'thread/unsubscribe',
            (await rpc.request('thread/unsubscribe', { threadId: nativeId })).status,
          )
        else {
          await rpc.request('session/close', { sessionId: nativeId })
          hook('session/close')
        }
      }
    } finally {
      await rpc.close()
      await mcp.close()
    }
    return rpc.exited
  }
  return {
    nativeId,
    access,
    send,
    steer,
    interrupt,
    close,
    pid: rpc.pid,
    exited: rpc.exited,
    get canSteer() {
      return !!turnId
    },
  }
}
export type Session = Awaited<ReturnType<typeof openSession>>
