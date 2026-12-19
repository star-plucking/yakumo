import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { store } from '../apps/hub/src/store.ts'
import { rooms } from '../apps/hub/src/rooms.ts'
import { evolution, observePlan } from '../apps/hub/src/evolution.ts'
import { research } from '../apps/hub/src/research.ts'
import { settings } from '../apps/hub/src/core.ts'
import { digest, baseId, sandbox, factory } from '../packages/coordination-core/runtime.ts'
import { localReview } from '../apps/desktop/review.ts'
import type { Ask } from '../packages/protocol/coordination.ts'
import type { Device, Command } from '../packages/protocol/index.ts'

const owner = 'owner',
  target = { agent: 'codex' as const, nodeId: 'device', version: 1 }
const work = { ...target, workspaceId: 'w', project: 'test' }
const enable = { action: 'configure', enabled: true, target, attempts: 1 }
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'yk-lab-'))
  const s = store(dir)
  const d: Device = {
    id: 'device',
    name: 'dev',
    version: 1,
    online: true,
    enabled: true,
    manager: 'codex',
    consult: true,
    workspaces: [{ id: 'w', project: 'test', alias: 'demo', base: '' }],
    runtimes: [{ kind: 'codex', delivery: 'steer', version: 'v' }],
  }
  s.run('INSERT INTO devices VALUES(?,?,?,?)', d.id, owner, 'fixture', JSON.stringify(d))
  const room = rooms(s, () => true)
  t.after(() => {
    s.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, s, d, room }
}
async function wait(done: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (done()) return
    await delay(40)
  }
  assert.fail('等待超时')
}
test('澄清优先于首次写入、禁止代答、保留用户决策、后续追问不能继续派工', (t) => {
  const { room, s, d } = fixture(t)
  const { id } = room.create(owner, { ...work, goal: '帮我优化一下' })
  const read = () => s.load(id)
  const ask = read().spec!.pending!
  const act = (data: object, by = owner) => room.user(read(), { revision: 1, ...data }, by)
  assert.equal(s.runs(id).length, 0)
  const reply = { action: 'clarify', questionId: ask.id, answer: '检查冗余请求，给出分析报告' }
  assert.throws(() => act(reply, 'other'), /发起人/)
  act(reply)
  assert.throws(() => act(reply))
  assert.equal(s.runs(id).length, 1)
  const [cmd] = s.all<Command>('SELECT command AS data FROM commands')
  assert.match(cmd.prompt, /冗余请求/)
  const tool = (name: string, a: Record<string, unknown>) => room.tool(d, cmd.commandId, name, a)
  tool('ask_user', { text: '是否包含缓存问题？', options: ['是', '否'] })
  assert.throws(() => tool('submit_for_acceptance', { summary: 'x' }), /等待/)
  act({ action: 'clarify', questionId: read().spec!.pending!.id, answer: '是' })
  assert.equal(read().spec!.answers.length, 2)
  assert.equal(s.runs(id).length, 2)
})
test('自主推进保留验收条件，复核返工仅一次，终稿需本人确认', (t) => {
  const { room, s, d } = fixture(t)
  const { plans } = room
  const step = { ...work, kind: 'task', criteria: '提交可核验的结论', dependsOn: [], goal: '分析主路径' }
  const create = plans.action(owner, {
    action: 'create',
    draftId: 'demo',
    project: 'test',
    goal: '分析并交付',
    steps: [step, { ...step, goal: '交付报告', dependsOn: [1] }],
  })
  plans.action(owner, { ...create, action: 'approve', version: 1, autonomous: true, budget: 1 })
  const plan = () => plans.list(owner)[0]
  const submit = () => {
    const [cmd] = s.all<Command>(
      "SELECT command AS data FROM commands WHERE json_extract(command,'$.type')='run.start' ORDER BY rowid DESC",
    )
    room.tool(d, cmd.commandId, 'submit_for_acceptance', { summary: '独立结果', artifacts: [] })
    room.receipt(d, { commandId: cmd.commandId, id: randomUUID(), stage: 'completed' })
    plans.advance()
  }
  plans.advance()
  submit()
  const [job] = plans.checks()
  assert.ok(job)
  plans.verify(job, 'return', '补来源')
  plans.advance()
  assert.equal(plan().steps[0].taskRevision, 2)
  assert.match(s.load(plan().steps[0].taskId!).criteria, /可核验的结论/)
  plans.verify(job, 'pass', '过期')
  assert.equal(plan().steps[1].taskId, undefined)
  submit()
  plans.verify(plans.checks()[0], 'pass', '证据充分')
  plans.advance()
  assert.equal(plan().steps[0].autoAccepted, true)
  submit()
  assert.equal(plan().steps[1].state, 'review')
  assert.equal(plans.checks().length, 0)
  assert.equal(plan().state, 'running')
})
test('默认关闭，不补跑历史，重复问题只启动一次；关闭中止排队及在途模型', async (t) => {
  const { s } = fixture(t)
  let calls = 0,
    aborted = false,
    online = false
  const ask: Ask = async (_t, _p, signal) => {
    calls++
    return new Promise((_, reject) =>
      signal.addEventListener('abort', () => {
        aborted = true
        reject(Error('已停止'))
      }),
    )
  }
  const lab = evolution(
    s,
    () => ask,
    () => online,
    () => {},
  )
  function sample(id: string) {
    observePlan(s, {
      owner,
      goal: 'a',
      id,
      project: 'test',
      version: 1,
      steps: [],
      state: 'cancelled',
      started: Date.now(),
      updated: Date.now(),
    })
  }
  sample('old')
  assert.deepEqual(lab.view(owner).samples, [])
  assert.throws(() => lab.action(owner, { action: 'start', goal: '试验' }), /关闭/)
  lab.action(owner, enable)
  sample('a')
  sample('a')
  assert.equal(lab.view(owner).runs.length, 0)
  sample('b')
  sample('c')
  lab.kick()
  assert.equal(lab.view(owner).runs.length, 1)
  assert.equal(calls, 0)
  lab.action(owner, { action: 'configure', enabled: false })
  online = true
  lab.kick()
  assert.equal(lab.view(owner).runs[0].state, 'cancelled')
  assert.equal(calls, 0)
  lab.action(owner, enable)
  lab.action(owner, { action: 'start', goal: '优化来源排序' })
  lab.kick()
  assert.equal(calls, 1)
  lab.action(owner, { action: 'configure', enabled: false })
  assert.equal(aborted, true)
  await delay(10)
  assert.equal(lab.view(owner).runs[0].state, 'cancelled')
  assert.equal(lab.view('other').runs.length, 0)
  lab.close()
})
test('隔离执行拒绝越界、依赖绕过、文件读取和未校验源码', () => {
  assert.throws(() => sandbox({ '../x.ts': '', 'core.ts': '' }, []))
  assert.throws(() =>
    sandbox(
      { 'core.ts': "import fs from 'node:fs'; export const decide=()=>fs.readFileSync('/etc/passwd')" },
      [{ phase: 'review', goal: 'test' }],
    ),
  )
  assert.throws(
    () =>
      sandbox({ 'core.ts': 'export const decide=()=>({order:[1]})' }, [
        {
          phase: 'plan',
          steps: [
            { kind: 'task', state: 'active', dependsOn: [], goal: 'a' },
            { kind: 'task', state: 'pending', dependsOn: [1], goal: 'b' },
          ],
        },
      ]),
    /依赖未完成/,
  )
})
test('真实构建与隔离对照，个人发布、生效、旧计划固定、关闭后回滚', async (t) => {
  const { s, room } = fixture(t)
  const files = {
    'core.ts': factory['core.ts'].replace(
      /input\.sources\.map\(\([^\n]*?=> index\)/,
      'input.sources.map((_, i) => i).sort((a,b)=>Number(input.sources[b].primary)-Number(input.sources[a].primary)||input.sources[b].date.localeCompare(input.sources[a].date))',
    ),
  }
  assert.notDeepEqual(files, factory)
  const ask: Ask = async (_t, prompt) => {
    if (prompt.startsWith('你是 yakumo'))
      return { text: JSON.stringify({ hypothesis: '优先一手来源', files }) }
    if (prompt.startsWith('你是独立验收员'))
      return { text: JSON.stringify({ pass: true, reason: '先按一手来源排序' }) }
    return {
      text: JSON.stringify({ choice: 'local', citations: [3, 4], report: '对照结果' }),
      tokens: 20,
    }
  }
  const lab = evolution(
    s,
    () => ask,
    () => true,
    () => {},
  )
  const before = room.create(owner, { ...work, goal: '提交调研报告' })
  lab.action(owner, enable)
  lab.action(owner, { action: 'start', goal: '改进一手来源排序' })
  lab.kick()
  const run = () => lab.view(owner).runs[0]
  await wait(() => run().state !== 'running')
  assert.equal(run().state, 'ready', JSON.stringify(run().candidates[0].reason))
  const c = run().candidates[0]
  const release = { action: 'publish', id: run().id, candidate: c.id }
  assert.throws(() => lab.action('other', release))
  assert.equal(settings(s, owner).active, baseId)
  lab.action(owner, release)
  assert.equal(s.load(before.id).core, baseId)
  const next = room.create(owner, { ...work, goal: '提交报告' })
  assert.equal(s.load(next.id).core, c.id)
  assert.equal(settings(s, 'other').active, baseId)
  lab.action(owner, { action: 'configure', enabled: false })
  assert.equal(settings(s, owner).active, c.id)
  lab.action(owner, { action: 'rollback', current: c.id, id: baseId })
  assert.equal(settings(s, owner).active, baseId)
  assert.equal(s.load(next.id).core, c.id)
  lab.close()
})
test('公开检索只接收公开问题，独立调查、交叉复核和引用原文校验', async (t) => {
  const { s } = fixture(t)
  let searches = 0
  const service = research(
    s,
    () => async (_ref, prompt, _signal, web) => {
      if (web) {
        assert.doesNotMatch(prompt, /内部未发布/)
        searches++
        return {
          text: JSON.stringify([{ title: '说明', origin: 'https://example.org', text: '支持查询' }]),
        }
      }
      if (prompt.includes('recommendation'))
        return {
          text: JSON.stringify({
            recommendation: '走只读查询',
            unknown: '延迟',
            disagreement: '无',
            citations: [{ id: 2, claim: '可查', quote: searches === 1 ? '支持查询' : '虚构原文' }],
          }),
        }
      return { text: '需要复核 [1]' }
    },
    () => {},
  )
  const data = {
    action: 'start',
    agents: [target, target],
    goal: '比较接入方案',
    publicQuery: '支持查询吗',
    sources: [{ title: '设计稿', origin: '内部', text: '内部未发布' }],
  }
  for (const expected of ['review', 'failed']) {
    service.action(owner, data)
    await wait(() => service.list(owner)[0].state !== 'running')
    const [r] = service.list(owner)
    assert.equal(r.state, expected)
    assert.equal(r.opinions.length, 3)
    if (r.state === 'review') service.action(owner, { action: 'accept', id: r.id })
  }
  assert.deepEqual(service.list('other'), [])
  service.close()
})
test('单机快照锁定，独立首轮和交叉复核分别重试，版本更改后标记过期', async (t) => {
  const { dir } = fixture(t)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir })
  git('init', '-q')
  const path = join(dir, 'example.ts')
  writeFileSync(path, 'let a=1\n')
  git('add', 'example.ts')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'init')
  writeFileSync(path, 'let a=2\n')
  const calls: string[] = []
  const service = localReview(dir, join(dir, 'reviews'), async (agent, prompt) => {
    calls.push(agent)
    if (calls.length === 2) throw Error('临时失败')
    if (calls.length <= 3) {
      assert.doesNotMatch(prompt, /评审一的备注/)
      return { text: '[{"line":7,"title":"问题","reason":"评审一的备注"}]' }
    }
    assert.match(prompt, /评审一的备注/)
    return { text: calls.length === 4 ? '' : '报告' }
  })
  const { id } = await service.call('review_preview', {
    path: dir,
    goal: '检查常量',
    agents: ['antigravity', 'codex'],
  })
  await service.call('review_start', { id })
  assert.equal((await service.call('review_status', { id, wait: true })).state, 'failed')
  await service.call('review_retry', { id })
  const incomplete = await service.call('review_status', { id, wait: true })
  assert.equal(incomplete.state, 'failed')
  assert.equal(incomplete.completed, 2)
  assert.equal(incomplete.report, undefined)
  await service.call('review_retry', { id })
  assert.equal((await service.call('review_status', { id, wait: true })).report, '报告')
  assert.deepEqual(calls, ['antigravity', 'codex', 'codex', 'antigravity', 'antigravity'])
  writeFileSync(path, 'let a=3\n')
  assert.equal((await service.call('review_status', { id })).stale, true)
  service.close()
})

test('实验归档可独立复演两代源码，来源排序会传给下一代', () => {
  const { baseline, trials } = JSON.parse(readFileSync('docs/v0.7-experiments.json', 'utf8'))
  let parent = digest(baseline)
  for (const trial of trials) {
    assert.equal(trial.parent, parent)
    assert.equal(trial.id, digest(trial.files))
    parent = trial.id
  }
  const evidence = [false, true, true].map((primary, i) => ({
    title: '例',
    text: '记录',
    origin: '来源' + i,
    date: '2026-01-0' + (1 + i),
    primary,
  }))
  const replay = (files: typeof factory) =>
    sandbox(files, [
      { phase: 'research', sources: evidence, goal: '比较证据' },
      {
        phase: 'plan',
        steps: [[], [], [2]].map((dependsOn, index) => ({
          kind: 'task',
          goal: String(index),
          dependsOn,
          state: 'pending',
        })),
      },
    ]).map((x) => x.order)
  assert.deepEqual(replay(baseline), [
    [0, 1, 2],
    [0, 1],
  ])
  assert.deepEqual(replay(trials[0].files), [
    [2, 1, 0],
    [0, 1],
  ])
  assert.deepEqual(replay(trials[1].files), [
    [2, 1, 0],
    [1, 0],
  ])
})

test('Skill 多人并行，轮内隔离，失败只补缺席成员，再汇总所有轮次', async (t) => {
  const { dir } = fixture(t)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir })
  git('init', '-q')
  writeFileSync(join(dir, 'a.ts'), 'let a=1\n')
  git('add', 'a.ts')
  git('-c', 'user.name=T', '-c', 'user.email=t@example.org', 'commit', '-qm', 'base')
  writeFileSync(join(dir, 'a.ts'), 'let a=2\n')
  const input = { path: dir, goal: '检查常量改动' }
  const agents = ['codex', 'claude', 'antigravity']
  const calls: string[] = []
  const gate = Promise.withResolvers<void>()
  let once = true
  const service = localReview(dir, join(dir, 'reviews'), async (agent, prompt) => {
    if (prompt.includes('独立分析')) {
      calls.push('1' + agent)
      await gate.promise
      return { text: JSON.stringify([{ line: 7, title: agent, reason: '首轮证据' }]) }
    }
    for (const name of agents) assert.ok(prompt.includes('"title":"' + name + '"'))
    if (prompt.includes('第 2 轮交叉评审')) {
      calls.push('2' + agent)
      assert.doesNotMatch(prompt, /第二轮意见/)
      if (once && agent === 'claude') {
        once = false
        throw Error('中断')
      }
      return { text: '第二轮意见' + agent }
    }
    for (const name of agents) assert.ok(prompt.includes('第二轮意见' + name))
    if (prompt.includes('第 3 轮交叉评审')) {
      calls.push('3' + agent)
      assert.doesNotMatch(prompt, /第三轮意见/)
      return { text: '第三轮意见' + agent }
    }
    for (const name of agents) assert.ok(prompt.includes('第三轮意见' + name))
    calls.push('汇总' + agent)
    return { text: '最终报告' }
  })
  t.after(service.close)
  const defaults = await service.call('review_preview', input)
  assert.deepEqual(defaults.agents, ['codex', 'codex'])
  assert.equal(defaults.rounds, 1)
  for (const rounds of [0, 1.5, 7, '2'])
    await assert.rejects(service.call('review_preview', { ...input, rounds }), /轮次/)
  for (const list of [['codex'], ['codex', 'invalid']])
    await assert.rejects(service.call('review_preview', { ...input, agents: list }), /评审/)
  await assert.rejects(
    service.call('review_preview', { ...input, agents, hosts: ['local', 'local'] }),
    /主机/,
  )
  const { id, roles } = await service.call('review_preview', { ...input, agents, rounds: 3 })
  assert.equal(roles?.length, 3)
  await service.call('review_start', { id })
  assert.deepEqual(
    calls,
    agents.map((a) => '1' + a),
  )
  gate.resolve()
  const failed = await service.call('review_status', { id, wait: true })
  assert.equal(failed.state, 'failed')
  assert.equal(failed.round, 2)
  assert.equal(failed.completed, 2)
  assert.equal(calls.length, 6)
  await service.call('review_retry', { id })
  const done = await service.call('review_status', { id, wait: true })
  assert.equal(done.report, '最终报告', JSON.stringify(done.errors))
  assert.equal(done.completed, 3)
  assert.deepEqual(calls.slice(6), ['2claude', '3codex', '3claude', '3antigravity', '汇总codex'])
})
