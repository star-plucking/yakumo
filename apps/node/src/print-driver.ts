import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { capture, type DriverHook, type ImageInput } from './activity.ts'
import { join } from 'node:path'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import type { bridge } from './mcp.ts'

export function program(kind: string) {
  if (kind === 'zcode' && !process.env.COLLAB_ZCODE_CLI)
    throw new Error('请设置 COLLAB_ZCODE_CLI 指向 ZCode 的 zcode.cjs')
  if (kind === 'zcode')
    return {
      bin: process.execPath,
      args: [process.env.COLLAB_ZCODE_CLI!],
      env: { ...process.env, ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: process.env.COLLAB_ZCODE_PROVIDER },
    }
  return { bin: kind === 'antigravity' ? 'agy' : kind, args: [], env: process.env }
}

export function printSession(
  kind: 'claude' | 'zcode',
  cwd: string,
  mcp: Awaited<ReturnType<typeof bridge>>,
  hook: DriverHook,
  nativeId: string,
  dir: string,
  review = false,
  discussion = false,
) {
  const limited = review || discussion
  const cli = program(kind)
  const done = Promise.withResolvers<{ code: number | null; signal: string | null }>()
  const claude = kind === 'claude'
  if (!claude) {
    mkdirSync(join(dir, '.zcode', 'cli'), { recursive: true, mode: 0o700 })
    writeFileSync(
      join(dir, '.zcode/cli/config.json'),
      JSON.stringify({ mcp: { servers: review ? {} : { collab: { type: 'stdio', ...mcp.config } } } }),
      { mode: 0o600 },
    )
    cli.env = { ...cli.env, HOME: dir, ZCODE_DATA_BASE_DIR: process.env.HOME }
  }
  const access = {
    requested: 'full' as const,
    verification: 'requested' as 'requested' | 'confirmed' | 'limited',
    source: claude ? '--permission-mode' : '--mode',
    nativeMode: undefined as string | undefined,
  }
  let child: ChildProcess | undefined
  async function send(
    text: string,
    _skills: { type: 'skill'; name: string; path: string }[] = [],
    images: ImageInput[] = [],
  ) {
    const activity = capture(cwd, hook)
    const message =
      claude && images.length
        ? JSON.stringify({
            type: 'user',
            message: {
              role: 'user',
              content: [
                { type: 'text', text },
                ...images.map(({ path, mimeType }) => ({
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: mimeType,
                    data: readFileSync(path).toString('base64'),
                  },
                })),
              ],
            },
          }) + '\n'
        : text
    const args = claude
      ? [
          '-p',
          '--input-format',
          images.length ? 'stream-json' : 'text',
          '--output-format',
          'stream-json',
          '--verbose',
          '--permission-mode',
          limited ? 'dontAsk' : 'bypassPermissions',
          '--strict-mcp-config',
          ...(discussion ? ['--tools', '', '--allowedTools', 'mcp__collab'] : []),
          ...(review
            ? ['--tools', '', '--no-session-persistence']
            : ['--mcp-config', JSON.stringify({ mcpServers: { collab: mcp.config } })]),
        ]
      : [
          ...cli.args,
          '--cwd',
          cwd,
          '--mode',
          limited ? 'plan' : 'yolo',
          ...(limited ? ['--disallowed-tools', 'Bash Edit Write Agent'] : []),
          '--json',
          ...images.flatMap(({ path }) => ['--attach', path]),
          '--prompt',
          text,
        ]
    if (nativeId) args.push('--resume', nativeId)
    const proc = spawn(cli.bin, args, { cwd, detached: true, env: cli.env })
    child = proc
    const closed = once(proc, 'close')
    let stdout = '',
      stderr = '',
      answer: string | undefined,
      problem = ''
    proc.stderr.on('data', (data) => {
      stderr = (stderr + data).slice(-1200)
    })
    proc.stdin.end(claude ? message : undefined)
    if (claude) {
      createInterface({ input: proc.stdout }).on('line', (line) => {
        const event = JSON.parse(line)
        activity.claude(event)
        if (event.type === 'system' && event.subtype === 'init') {
          nativeId = event.session_id
          if (event.permissionMode) {
            access.nativeMode = event.permissionMode
            access.verification = event.permissionMode === 'bypassPermissions' ? 'confirmed' : 'limited'
            access.source = 'system/init'
          }
          hook('print/accepted')
        }
        if (event.type === 'result') {
          if (event.is_error) problem = event.result || event.subtype
          else answer = event.result
        }
      })
    } else {
      proc.stdout.setEncoding('utf8')
      proc.stdout.on('data', (data) => {
        stdout += data
      })
    }
    const [code, signal] = await closed
    child = undefined
    if (code !== 0 || problem)
      throw new Error(kind + ' ' + (signal ?? code) + ' ' + (problem || stderr.trim().slice(-380)))
    if (!claude) {
      const response = JSON.parse(stdout)
      activity.acpResult(response)
      nativeId = response.sessionId
      answer = response.response
      hook('print/accepted')
    }
    if (!nativeId || typeof answer !== 'string') throw new Error(kind + ' 缺少会话 ID 或最终回复')
    return answer
  }
  async function interrupt() {
    if (child?.pid) process.kill(-child.pid, 'SIGTERM')
  }
  return {
    get nativeId() {
      return nativeId
    },
    access,
    send,
    canSteer: false,
    get pid() {
      return child?.pid
    },
    async steer() {
      throw new Error('当前客户端逐轮接收')
    },
    interrupt,
    exited: done.promise,
    async close() {
      await mcp.close()
      done.resolve({ code: 0, signal: null })
      return done.promise
    },
  }
}
