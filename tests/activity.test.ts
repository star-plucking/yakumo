import { test } from 'node:test'
import assert from 'node:assert/strict'
import { codexQuota, agyQuota, readQuota } from '../apps/node/src/quota.ts'
import { capture, activityBuffer, fileActivity } from '../apps/node/src/activity.ts'
import { recordActivity, startActivity } from '../apps/hub/src/activity.ts'
import type { Command, Run, Receipt } from '../packages/protocol/index.ts'
import {
  activityHistory,
  safeFile,
  commandName,
  toolName,
  type ActivityFrame,
} from '../packages/protocol/activity.ts'

test('旧版执行历史只取房间实际回执，不估算时间或用量', () => {
  const run: Run = { id: 'a', memberId: 'm', revision: 1, stage: 'completed' }
  const events = ['queued', 'accepted', 'completed'].map((kind, seq) => ({
    runId: 'a',
    kind,
    seq,
    time: 1000 + 100 * seq,
    actor: 'm',
    revision: 1,
    text: '',
  }))
  const [one, two] = activityHistory([run, { ...run, id: 'b' }], events)
  assert.equal(one.activity?.queuedAt, 1000)
  assert.equal(one.activity?.startedAt, 1100)
  assert.equal(one.activity?.finishedAt, 1200)
  assert.equal(one.activity?.tokens, undefined)
  assert.equal(two.activity, undefined)
  assert.equal(run.activity, undefined)
})
function track() {
  const run: Run = {
    id: 'run',
    stage: 'queued',
    memberId: 'a',
    revision: 1,
    activity: startActivity({ type: 'run.start' } as Command),
  }
  const frames: ActivityFrame[] = []
  const receive = (r: Omit<Receipt, 'id' | 'commandId'>) =>
    recordActivity(run, { id: 'x', commandId: 'test', ...r })
  const buffer = activityBuffer((activity) => {
    frames.push(activity)
    receive({ activity })
  })
  const feed = capture('/home/demo/repo', (_name, _info, data) => {
    if (data) buffer.add(data)
  })
  return { a: run.activity!, receive, feed, buffer, frames }
}

test('执行面板 · 同次调用合并，限定命令、路径与工具，不传命令参数或内容', () => {
  const { a, receive, feed, buffer, frames } = track()
  receive({ stage: 'accepted' })
  const item = {
    id: 'LOCAL_SECRET',
    type: 'commandExecution',
    command: 'git status --porcelain secret',
    commandActions: [{ type: 'unknown' }],
    aggregatedOutput: 'DO_NOT_FORWARD',
  }
  feed.codex('item/started', { item })
  buffer.flush()
  assert.equal(a.steps?.[0].state, 'running')
  feed.codex('item/completed', { item: { ...item, exitCode: 1 } })
  feed.codex('item/completed', { item: { type: 'agentMessage', id: 'message', text: 'PRIVATE_TEXT' } })
  feed.codex('item/completed', {
    item: {
      type: 'commandExecution',
      id: 'read',
      commandActions: [
        { type: 'read', path: '/home/demo/repo/src/main.ts' },
        { type: 'search', query: 'PRIVATE_TEXT' },
      ],
    },
  })
  feed.codex('item/completed', {
    item: {
      type: 'fileChange',
      id: 'write',
      changes: [{ path: '../other/name.py' }, { path: './src/theme.css', diff: 'PRIVATE_TEXT' }],
    },
  })
  feed.codex('item/completed', {
    item: { type: 'mcpToolCall', id: 'mcp', tool: 'send_message', arguments: { text: 'PRIVATE_TEXT' } },
  })
  const update = {
    tokenUsage: {
      total: { totalTokens: 140 },
      last: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    },
  }
  feed.codex('thread/tokenUsage/updated', update)
  feed.codex('thread/tokenUsage/updated', update)
  buffer.flush()
  receive({ stage: 'completed' })
  assert.equal(a.steps?.length, 6)
  assert.deepEqual(
    a.steps?.map((x) => x.target),
    ['git status', 'src/main.ts', undefined, undefined, 'src/theme.css', 'send_message'],
  )
  assert.equal(a.steps?.[0].state, 'failed')
  assert.deepEqual(a.tokens, { input: 10, output: 5, total: 15 })
  assert.ok(a.finishedAt! >= a.startedAt! && a.startedAt! >= a.queuedAt)
  assert.doesNotMatch(
    JSON.stringify(frames),
    /secret|PRIVATE_TEXT|home|_SECRET|DO_NOT_FORWARD|other|porcelain/,
  )
  for (const path of [
    '.env',
    '/outside/project.ts',
    '../traversal',
    'id_rsa',
    'src/.git/config',
    'pem/tls.pem',
    'passwd',
    'cache/' + 'a'.repeat(48),
    'a\\/b',
    'api_key.py',
    'file\nname',
    'https://example.org',
  ])
    assert.equal(safeFile(path), undefined)
  assert.equal(safeFile('代码/主程序.c'), '代码/主程序.c')
  assert.equal(commandName("/bin/bash -lc 'pnpm test --key foo'"), 'pnpm test')
  assert.equal(commandName('MY_TOKEN=secret ./run'), undefined)
  assert.equal(toolName('mcp__collab__list_members'), 'list_members')
  assert.equal(toolName('customer-project-custom-tool'), undefined)
})
test('执行面板 · 交叉评审分批统计，ACP 消耗与上下文分列，Claude 含缓存输入', () => {
  const { a, buffer, feed, frames } = track()
  feed.acp({
    sessionUpdate: 'tool_call',
    kind: 'other',
    title: 'read',
    toolCallId: 'r1',
    rawInput: { file_path: '/home/demo/repo/lib/file.ts' },
  })
  feed.acp({ sessionUpdate: 'tool_call_update', toolCallId: 'r1', status: 'completed' })
  feed.acp({ sessionUpdate: 'usage_update', used: 1027, size: 128000 })
  feed.acp({ sessionUpdate: 'usage_update', used: 1035, size: 128000 })
  buffer.flush()
  assert.ok(!a.tokens)
  assert.deepEqual(a.context, { used: 1035, size: 128000 })
  feed.acpResult({ usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15 } })
  feed.claude({
    type: 'assistant',
    message: {
      content: [
        {
          type: 'tool_use',
          id: 't',
          name: 'Edit',
          input: { file_path: 'index.js', new_string: 'PRIVATE_TEXT' },
        },
      ],
    },
  })
  feed.claude({
    type: 'user',
    message: {
      content: [{ type: 'tool_result', tool_use_id: 't', is_error: true, content: 'PRIVATE_TEXT' }],
    },
  })
  feed.claude({
    type: 'result',
    usage: {
      input_tokens: 10,
      cache_read_input_tokens: 3,
      cache_creation_input_tokens: 4,
      output_tokens: 2,
    },
  })
  buffer.add(fileActivity('snapshot', ['module/manager.cpp']))
  buffer.flush()
  assert.deepEqual(
    a.steps?.map((x) => [x.target, x.state]),
    [
      ['lib/file.ts', 'done'],
      ['index.js', 'failed'],
      ['module/manager.cpp', 'done'],
    ],
  )
  assert.deepEqual(a.tokens, { input: 29, output: 5, total: 34 })
  assert.doesNotMatch(JSON.stringify(frames), /PRIVATE_TEXT/)
})
test('执行面板 · Hub 仅保存最近 80 个受限条目', () => {
  const { a, buffer, receive } = track()
  buffer.add(
    fileActivity(
      'snapshot',
      Array.from({ length: 91 }, (_, i) => i + '.ts'),
    ),
  )
  buffer.flush()
  assert.equal(a.omitted, 11)
  assert.equal(a.steps?.length, 80)
  assert.equal(a.steps?.[0].target, '11.ts')
  receive({
    activity: {
      steps: [{ id: '1234567890ab', kind: 'read', target: '/etc/secret', state: 'done' }],
      tokens: { input: 0, output: -1, total: 99 },
    },
  })
  assert.equal(a.steps?.at(-1)?.target, undefined)
  assert.ok(!a.tokens)
})

test('额度 · 仅保留已知窗口、比例和重置时刻，不上传账户信息及余额', async () => {
  const account = {
    primary: { usedPercent: 60, windowDurationMins: 300, resetsAt: 1750230634 },
    secondary: null,
    credits: { balance: 987 },
    accountId: 'PRIVATE',
  }
  assert.deepEqual(codexQuota(account), [
    { agent: 'codex', minutes: 300, remaining: 40, resetAt: 1750230634000 },
  ])
  const group = {
    name: 'Gemini Models',
    buckets: [
      { window: '5h', remaining_fraction: 0.72, reset_time: '2026-12-15T15:00:00Z' },
      { window: 'weekly', remaining_fraction: 0 },
    ],
  }
  assert.deepEqual(agyQuota([group, { ...group, name: 'PRIVATE' }]), [
    {
      agent: 'antigravity',
      group: 'gemini',
      minutes: 300,
      remaining: 72,
      resetAt: Date.parse('2026-12-15T15:00:00Z'),
    },
    { agent: 'antigravity', group: 'gemini', minutes: 10080, remaining: 0, resetAt: undefined },
  ])
  assert.deepEqual(await readQuota(['dsh', 'claude', 'zcode']), [])
})
