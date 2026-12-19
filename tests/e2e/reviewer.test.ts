import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { setDefaultCACertificates } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { store } from '../../apps/hub/src/store.ts'
import { build } from '../../apps/hub/src/server.ts'
import { saveConfig, startNode, type Driver } from '../../apps/node/src/client.ts'
import { findings, verdict, type Room } from '../../packages/protocol/index.ts'

test(
  'Reviewer · 同版本独立评审、多轮互证、显式补丁、Skill 版本及成员范围',
  { timeout: 45000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'reviewer-')),
      tls = join(root, 'tls')
    execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
    setDefaultCACertificates([readFileSync(join(tls, 'cert.pem'), 'utf8')])
    const db = store(root)
    function account(n: string) {
      db.createUser(n, 'pw')
      return 'collab=' + db.login(n, 'pw')
    }
    const alice = account('alice'),
      bob = account('bob')
    db.db.close()
    const app = await build(root, tls)
    const url = await app.listen({ host: '127.0.0.1', port: 0 })
    const nodes: ReturnType<typeof startNode>[] = []
    t.after(async () => {
      for (const node of nodes) await node.close()
      await app.close()
      rmSync(root, { recursive: true })
    })
    async function api(path: string, body?: object, owner = alice, status = 200) {
      const r = await fetch(url + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { cookie: owner, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const v = (await r.json()) as any
      assert.equal(r.status, status, path + ' ' + v.error)
      return v
    }
    async function wait(f: () => Promise<boolean>) {
      for (let i = 0; i < 240; i++) {
        if (await f()) return
        await delay(30)
      }
      assert.fail('timeout')
    }
    const project = 'app',
      code = 'function positive(n) {\n  return n >= 0\n}\n'
    const messages: string[] = [],
      calls: any[] = [],
      directories = new Set<string>()
    let bad = false,
      wrongLine = false,
      wrongApproval = false,
      wrongEvidence = false
    const driver: Driver = async (_kind, cwd, tools, _call, hook, resume, _dir, review) => {
      const closed = Promise.withResolvers<{ code: number; signal: null }>()
      const status = { code: 0, signal: null }
      return {
        nativeId: randomUUID(),
        pid: undefined,
        access: { requested: 'full', verification: 'requested', source: 'test' },
        interrupt: async () => {},
        steer: async () => {},
        canSteer: false,
        exited: closed.promise,
        close: async () => {
          closed.resolve(status)
          return status
        },
        send: async (text) => {
          if (!review) {
            hook?.('turn/start')
            messages.push(text)
            return 'ok'
          }
          assert.equal(tools.length, 0)
          assert.equal(resume, '')
          assert.ok(!cwd.startsWith(root))
          assert.ok(!directories.has(cwd))
          directories.add(cwd)
          const lines = text.split('\n')
          const data = JSON.parse(lines.find((s) => s.startsWith('{"project"'))!)
          if (!data.files) {
            const snapshot = JSON.parse(lines.at(-1)!)
            if (!snapshot.files.length) {
              assert.ok(snapshot.index.paths.some((p: string) => p.startsWith('positive.js ')))
              assert.ok(!text.includes('SENSITIVE_TEST_KEY'))
              return JSON.stringify({
                inspect: {
                  search: ['positive'],
                  files: [{ path: 'positive.js', count: 3 }, { path: '../private' }],
                },
              })
            }
            assert.deepEqual(
              snapshot.files.map((f: any) => f.path),
              ['positive.js'],
            )
            data.files = snapshot.files
          }
          calls.push(data)
          assert.equal(data.files[0].code.split('\n')[1], '2 |   return n >= 0')
          if (data.approved) {
            if (wrongApproval) {
              wrongApproval = false
              return JSON.stringify({
                edits: [
                  {
                    issues: ['not-approved'],
                    file: 'positive.js',
                    line: 2,
                    before: '  return n >= 0',
                    after: '  return n > 0',
                  },
                ],
              })
            }
            const line = wrongLine ? 1 : 2
            wrongLine = false
            return JSON.stringify({
              edits: [
                {
                  issues: data.approved.map((f: any) => f.id),
                  file: 'positive.js',
                  line,
                  before: '  return n >= 0',
                  after: '  return n > 0',
                },
              ],
            })
          }
          if (data.reviewer === 2 && bad) {
            bad = false
            return '{"summary":"incomplete"}'
          }
          await delay(data.reviewer === 1 ? 30 : 5)
          assert.ok(data.history.every((x: any) => x.round < data.round))
          if (data.round === 1) assert.equal(data.history.length, 0)
          else assert.equal(data.history.length, 2 * (data.round - 1))
          const item = {
            severity: '高',
            file: 'positive.js',
            line: 2,
            title: '零被当成正数',
            evidence: 'positive(0) 返回真',
            suggestion: '改用严格大于',
            verify: '测试 0 和 1',
          }
          if (wrongEvidence && data.reviewer === 1) {
            wrongEvidence = false
            item.line = 5000
          }
          return JSON.stringify({
            summary: '结果 ' + data.reviewer,
            findings: data.round === 1 && data.reviewer === 1 ? [item] : [],
            checks: data.requiredChecks.map((id: string) => ({
              id,
              vote: data.reviewer === 2 && data.round < 3 ? '反驳' : '认可',
              reason: '重新核对定义',
            })),
            questions: [{ to: data.reviewer === 1 ? 2 : 1, text: '零的预期是什么？' }],
          })
        },
      }
    }
    async function device(person: string, agent: 'codex' | 'claude') {
      const pair = await api('pair', { name: agent, ...(await api('pairs', {}, person)) }, person)
      const cwd = join(root, agent),
        dir = join(root, agent + '-node')
      mkdirSync(dir)
      const base = execFileSync('scripts/sample.sh', [cwd], { encoding: 'utf8' }).trim()
      writeFileSync(join(cwd, 'positive.js'), code)
      saveConfig(dir, {
        ...pair,
        enabled: true,
        url,
        agents: [agent],
        workspaces: [{ id: 'folder', path: cwd, alias: 'source', project, base }],
      })
      const node = startNode(dir, driver)
      nodes.push(node)
      await wait(async () => node.ready)
      return { nodeId: pair.id, agent, workspaceId: 'folder', project }
    }
    const a = await device(alice, 'codex'),
      b = await device(bob, 'claude')
    const teamId = (await api('teams', { name: 'review' })).id
    await api('teams/join', await api('teams/invite', { teamId }), bob)
    for (const [target, user] of [
      [a, alice],
      [b, bob],
    ] as const)
      await api('teams/share', { ...target, mode: 'work', agents: [target.agent], teamId }, user)
    const reviewers = (await api('home')).teams[0].targets
    const priv = await api('skills', { name: '本人规则', instructions: 'PRIVATE_SKILL' })
    const skill = await api('skills', { teamId, name: '证据', instructions: 'TEAM_SKILL' })
    await api('skills', { ...skill, teamId, name: '试改', instructions: 'wrong' }, bob, 403)
    assert.ok(!(await api('home', undefined, bob)).skills.some((x: any) => x.id === priv.id))
    for (const discussion of [true, false]) {
      const { id } = await api('tasks', {
        ...a,
        discussion,
        direct: true,
        peers: [a],
        goal: 'test',
        skills: [priv],
      })
      await wait(async () => messages.length === (discussion ? 1 : 2))
      assert.ok(messages.at(-1)?.includes('PRIVATE_SKILL'))
      await api('tasks/' + id + '/actions', { action: 'cancel', revision: 1 })
    }
    const files = await api('review-source', { ...a, query: 'positive' })
    assert.deepEqual(files.names, ['positive.js'])
    await api('review-source', { ...a, path: 'positive.js' }, bob, 403)
    const file = await api('review-source', { ...a, path: 'positive.js' })
    assert.equal(file.text, code)
    await api('review-source', { ...a, path: '../private' }, alice, 409)
    const create = {
      project,
      teamId,
      goal: '仅正数为真',
      reviewers,
      review: { rounds: 2, files: [file] },
      skills: [skill],
    }
    await api('tasks', { ...create, skills: [priv] }, alice, 403)
    await api('tasks', { ...create, reviewers: [reviewers[0], reviewers[0]] }, alice, 400)
    await api(
      'tasks',
      { ...create, review: { rounds: 2, files: [{ path: '../x', text: code }] } },
      alice,
      400,
    )
    bad = true
    const { id } = await api('tasks', create)
    const read = (): Promise<Room> => api('tasks/' + id)
    const action = (data: object, user = alice, status = 200) =>
      api('tasks/' + id + '/actions', { revision: 1, ...data }, user, status)
    const waitFor = async (state: string) => {
      await wait(async () => {
        const t = (await read()).task
        return t.state === state && t.review!.pending.every((p) => p.error)
      })
      return (await read()).task
    }
    const first = await waitFor('waiting')
    assert.equal(first.review!.pending.length, 1)
    assert.equal(first.review!.turns.length, 1)
    await api('skills', { ...skill, teamId, name: '证据', instructions: 'TEAM_SKILL_V2' })
    await api('tasks', create, alice, 409)
    await action({ action: 'retry_review' })
    const second = await waitFor('review')
    assert.equal(calls.filter((x) => x.round === 1).length, 3)
    assert.ok(calls.every((x) => x.skills[0].instructions === 'TEAM_SKILL'))
    assert.equal(second.review!.turns.length, 4)
    const item = findings(second.review!)[0]
    assert.equal(item.excerpt, '  return n >= 0')
    assert.equal(verdict(second.review!, item.id), '有分歧')
    assert.ok(!second.artifacts.some((f) => f.kind === 'patch'))
    const proof = second.review!.reportId
    const report = await fetch(url + '/api/tasks/' + id + '/files/' + proof, {
      headers: { cookie: bob },
    }).then((r) => r.text())
    assert.match(report, /有分歧/)
    assert.match(report, /positive.js 第 2 行/)
    await action({ action: 'continue_review', reportId: proof, text: '请确认零不为正' })
    const third = await waitFor('review')
    assert.equal(third.review!.turns.length, 6)
    assert.equal(verdict(third.review!, item.id), '一致认可')
    assert.ok(!third.artifacts.some((f) => f.kind === 'patch'))
    const fix = {
      action: 'review_patch',
      issues: [item.id],
      reportId: third.review!.reportId,
      memberId: third.members[0].id,
    }
    await action(fix, bob, 403)
    await action({ ...fix, reportId: proof }, alice, 409)
    assert.ok(!calls.some((x) => x.approved))
    wrongLine = true
    await action(fix)
    const rejected = await waitFor('waiting')
    assert.match(rejected.review!.pending[0].error!, /原文/)
    assert.ok(!rejected.artifacts.some((f) => f.kind === 'patch'))
    wrongApproval = true
    await action({ action: 'retry_review' })
    const outside = await waitFor('waiting')
    assert.match(outside.review!.pending[0].error!, /超出已批准/)
    assert.ok(!outside.artifacts.some((f) => f.kind === 'patch'))
    await action({ action: 'retry_review' })
    const patched = await waitFor('review')
    const patch = await fetch(url + '/api/tasks/' + id + '/files/' + patched.review!.patch!.artifactId, {
      headers: { cookie: alice },
    }).then((r) => r.text())
    assert.match(patch, /\+  return n > 0/)
    assert.equal(readFileSync(join(root, 'codex', 'positive.js'), 'utf8'), code)
    await action({ action: 'accept', artifacts: patched.proposal!.artifacts })
    assert.equal((await read()).task.state, 'done')

    // Different source and review hosts, original project changes during the review.
    const path = join(root, 'codex', 'positive.js')
    writeFileSync(path, code + '// padding line\n'.repeat(26000))
    writeFileSync(join(root, 'codex', '.env'), 'SENSITIVE_TEST_KEY')
    writeFileSync(join(root, 'claude', 'positive.js'), 'another branch')
    const request = { ...create, skills: [], draftId: randomUUID(), review: { rounds: 3, workspace: a } }
    await api('tasks', request, bob, 403)
    await api('tasks', { ...request, project: 'other' }, alice, 403)
    await api('tasks', { ...request, review: { ...request.review, files: [file] } }, alice, 400)
    wrongEvidence = true
    const opened = await api('tasks', request)
    const projectRoom = (): Promise<Room> => api('tasks/' + opened.id)
    const post = (params: object, who = alice, status = 200) =>
      api('tasks/' + opened.id + '/actions', { revision: 1, ...params }, who, status)
    writeFileSync(path, 'after snapshot')
    assert.equal((await api('tasks', request)).id, opened.id)
    await wait(async () => (await projectRoom()).task.review!.pending.every((p) => !!p.error))
    const rejectedLine = (await projectRoom()).task.review!
    assert.match(rejectedLine.pending[0].error!, /查阅范围/)
    assert.equal(rejectedLine.turns.length, 1)
    await post({ action: 'retry_review' })
    await wait(async () => (await projectRoom()).task.state === 'review')
    const result = (await projectRoom()).task
    const review = result.review!
    assert.ok(review.project!.bytes > 96 * 1024)
    assert.equal(review.turns.length, 6)
    assert.ok(review.turns.every((t) => t.reads?.some((f) => f.path === 'positive.js')))
    assert.equal(review.files.length, 0)
    assert.equal(findings(review)[0].excerpt, '  return n >= 0')
    assert.ok(!JSON.stringify(result).includes('SENSITIVE_TEST_KEY'))
    const generate = {
      ...fix,
      issues: [findings(review)[0].id],
      memberId: result.members[0].id,
      reportId: review.reportId,
    }
    await post(generate, bob, 403)
    await post(generate)
    await wait(async () => (await projectRoom()).task.state === 'review')
    assert.ok((await projectRoom()).task.review!.patch!.artifactId)
    assert.equal(readFileSync(path, 'utf8'), 'after snapshot')
    assert.equal(readFileSync(join(root, 'claude', 'positive.js'), 'utf8'), 'another branch')
  },
)
