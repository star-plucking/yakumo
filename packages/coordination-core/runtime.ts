import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { Bundle, Decide, Decision, Snapshot } from './types.ts'
import { decide } from './core.ts'

export const factory: Bundle = { 'core.ts': readFileSync(join(import.meta.dirname, 'core.ts'), 'utf8') }
export const contract = readFileSync(join(import.meta.dirname, 'types.ts'), 'utf8')
export const digest = (files: Bundle) =>
  createHash('sha256')
    .update(JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))))
    .digest('hex')
export const baseId = digest(factory)
export function materialize(files: Bundle) {
  if (
    !files ||
    typeof files['core.ts'] !== 'string' ||
    Object.keys(files).length > 12 ||
    Buffer.byteLength(JSON.stringify(files)) > 64000
  )
    throw Error('协作核心需要 core.ts，最多 12 个模块、64 KB')
  const root = mkdtempSync(join(tmpdir(), 'yakumo-core-'))
  try {
    for (const [name, source] of Object.entries(files)) {
      if (!/^[a-zA-Z][\w-]*\.ts$/.test(name) || name === 'types.ts' || typeof source !== 'string')
        throw Error('核心仅接受同一目录的 TypeScript 源码')
      writeFileSync(join(root, name), source)
    }
    writeFileSync(join(root, 'types.ts'), contract)
    writeFileSync(
      join(root, '_entry.ts'),
      `import { decide } from './core.ts'
import type { Decide } from './types.ts'
export const execute: Decide = decide`,
    )
    return root
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
}

export function isolation(dir: string) {
  return [
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    '--clearenv',
    '--ro-bind',
    '/usr/lib',
    '/usr/lib',
    '--ro-bind',
    '/usr/lib64',
    '/usr/lib64',
    '--symlink',
    'usr/lib',
    '/lib',
    '--symlink',
    'usr/lib64',
    '/lib64',
    '--ro-bind',
    process.execPath,
    '/node',
    '--ro-bind',
    dir,
    '/core',
    '--chdir',
    '/core',
  ]
}

// No generated module is imported into the Hub, the desktop helper or the test runner.
export function sandbox(files: Bundle, inputs: Snapshot[]): Decision[] {
  const dir = materialize(files)
  try {
    const script =
      "import {execute} from './_entry.ts';import {readFileSync} from 'node:fs';process.stdout.write(JSON.stringify(JSON.parse(readFileSync(0,'utf8')).map(i=>execute(i))))"
    const result = spawnSync(
      'bwrap',
      [
        ...isolation(dir),
        '/node',
        '--permission',
        '--allow-fs-read=/core',
        '--max-old-space-size=48',
        '--input-type=module',
        '-e',
        script,
      ],
      {
        input: JSON.stringify(inputs),
        encoding: 'utf8',
        timeout: 2000,
        killSignal: 'SIGKILL',
        maxBuffer: 128 * 1024,
      },
    )
    if (result.status !== 0)
      throw Error(result.error?.message ?? (result.stderr.slice(0, 600) || '核心运行超时'))
    const outputs = JSON.parse(result.stdout)
    if (!Array.isArray(outputs) || outputs.length !== inputs.length) throw Error('无效核心返回')
    return outputs.map((o, i) => validate(inputs[i], o))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
export function validate(input: Snapshot, output: Decision) {
  if (!output || typeof output !== 'object' || Array.isArray(output)) throw Error('无效的协作决策')
  if (input.phase === 'plan' || input.phase === 'research') {
    const bound = input.phase === 'plan' ? input.steps.length : input.sources.length
    const order = output.order
    if (
      !Array.isArray(order) ||
      new Set(order).size !== order.length ||
      order.some((n) => !Number.isInteger(n) || n < 0 || n >= bound)
    )
      throw Error('核心返回的序号重复或越界')
    if (input.phase === 'plan') {
      const ready = input.steps.map(
        (step) =>
          step.state === 'pending' && step.dependsOn.every((n) => input.steps[n - 1].state === 'done'),
      )
      if (ready.some((r, i) => r !== order.includes(i))) throw Error('派工缺失或依赖未完成')
    } else if (order.length !== bound) throw Error('未覆盖全部资料')
  }
  if (input.phase === 'review' || input.phase === 'research') {
    if (
      !Array.isArray(output.roles) ||
      output.roles.length !== 2 ||
      output.roles.some((r) => typeof r !== 'string' || !r.trim() || r.length > 240)
    )
      throw Error('需要两项独立分工')
  }
  if (input.phase === 'research') {
    const followups = output.followups
    if (
      !Array.isArray(followups) ||
      !followups.length ||
      followups.length > 4 ||
      followups.some(
        (x, i) =>
          ![0, 1].includes(x.agent) ||
          typeof x.goal !== 'string' ||
          !x.goal.trim() ||
          x.goal.length > 600 ||
          !Array.isArray(x.dependsOn) ||
          !x.dependsOn.length ||
          new Set(x.dependsOn).size !== x.dependsOn.length ||
          x.dependsOn.some((n) => !Number.isInteger(n) || n < 0 || n >= i + 2),
      ) ||
      !followups.some((x) => x.dependsOn.includes(0) && x.dependsOn.includes(1))
    )
      throw Error('补查必须依赖已完成的调查，并交叉核对双方原始意见')
  }
  if (input.phase === 'clarify' && output.question) validateQuestion(output.question)
  return output
}
export function validateQuestion(q: NonNullable<Decision['question']>) {
  if (
    typeof q?.text !== 'string' ||
    !q.text.trim() ||
    q.text.length > 600 ||
    !Array.isArray(q.options) ||
    q.options.length < 2 ||
    q.options.length > 4 ||
    new Set(q.options).size !== q.options.length ||
    q.options.some((o) => typeof o !== 'string' || !o.trim() || o.length > 300)
  )
    throw Error('请提供一个问题和 2 至 4 个不同选项')
}
export const engine = (files: Bundle): Decide =>
  digest(files) === baseId ? decide : (input) => sandbox(files, [input])[0]
