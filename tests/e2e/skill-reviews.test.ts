import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  existsSync,
  readdirSync,
} from 'node:fs'
import { setDefaultCACertificates } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { store } from '../../apps/hub/src/store.ts'
import { build } from '../../apps/hub/src/server.ts'
import {
  deviceApi,
  saveConfig,
  startNode,
  type Driver,
  type Config,
} from '../../apps/node/src/client.ts'
import { localReview } from '../../apps/desktop/review.ts'

test(
  'Skill 联审 · 配对、本人面板、跨机、断线补传、旧记录、失败重试与归档',
  { timeout: 45000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'yk-panel-')),
      tls = join(root, 'tls')
    execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
    setDefaultCACertificates([readFileSync(join(tls, 'cert.pem'), 'utf8')])
    const db = store(root)
    db.createUser('alice')
    db.createUser('guest')
    const alice = 'collab=' + db.createSession('alice', 1),
      guest = 'collab=' + db.createSession('guest', 1)
    // Even project-wide read permission must not automatically disclose a personal Skill review.
    db.run("INSERT INTO shares VALUES('alice','Project','','guest')")
    db.db.close()
    let hub = await build(root, tls)
    const url = await hub.listen({ host: '127.0.0.1', port: 0 })
    const nodes: ReturnType<typeof startNode>[] = []
    t.after(async () => {
      for (const node of nodes) await node.close()
      await hub.close()
      rmSync(root, { recursive: true, force: true })
    })
    async function api(path: string, body?: object, cookie = alice, expected = 200) {
      const res = await fetch(url + '/api' + path, {
        method: body ? 'POST' : 'GET',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = (await res.json()) as any
      assert.equal(res.status, expected, path + ' ' + JSON.stringify(data).slice(0, 250))
      return data
    }
    async function until(check: () => Promise<boolean> | boolean) {
      for (let i = 0; i < 240; i++) {
        if (await check()) return
        await delay(40)
      }
      assert.fail('等待联审状态超时')
    }
    function repository(name: string) {
      const dir = join(root, name)
      mkdirSync(dir)
      const git = (...args: string[]) => execFileSync('git', args, { cwd: dir })
      git('init', '-q')
      writeFileSync(join(dir, 'a.js'), 'const old=1\n')
      git('add', 'a.js')
      git('-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base')
      writeFileSync(join(dir, 'a.js'), 'const DIFF_ONLY_MARKER=2\n')
      return dir
    }
    const repo = repository('source-project'),
      unregistered = repository('unregistered')
    const local = join(root, 'laptop'),
      other = join(root, 'other'),
      reviews = join(root, 'reviews')
    let remote = 0
    const driver: Driver = async (_kind, cwd, tools, call, hook, resume, state, review) => {
      assert.equal(review, true)
      assert.equal(tools.length, 0)
      assert.notEqual(cwd, repo)
      const result = { code: 0, signal: null }
      return {
        nativeId: randomUUID(),
        access: { requested: 'full', verification: 'limited', source: 'fixture' },
        pid: undefined,
        canSteer: false,
        close: async () => result,
        exited: Promise.resolve(result),
        interrupt: async () => {},
        steer: async () => {},
        send: async (prompt) => {
          assert.match(prompt, /DIFF_ONLY_MARKER/)
          remote++
          return prompt.includes('逐条复核') ? '异机汇总' : '[]'
        },
      }
    }
    async function pair(dir: string, name: string) {
      mkdirSync(dir)
      const auth = await api('/pair', { name, ...(await api('/pairs', {})) })
      const cfg: Config = {
        ...auth,
        enabled: true,
        url,
        agents: ['codex', 'claude'],
        workspaces: [{ id: name, project: 'Project', alias: 'test', path: repo, base: '' }],
      }
      saveConfig(dir, cfg)
      const node = startNode(dir, driver)
      nodes.push(node)
      await until(() => node.ready)
      return cfg
    }
    const laptop = await pair(local, 'Laptop'),
      center = await pair(other, 'Center')
    const first = Promise.withResolvers<void>(),
      second = Promise.withResolvers<void>(),
      last = Promise.withResolvers<void>()
    let calls = 0
    const service = localReview(local, reviews, async () => {
      const n = ++calls
      await [first.promise, second.promise, last.promise][n - 1]
      return {
        text:
          n === 3
            ? '## Verified\n\nBoundary check'
            : n === 1
              ? '[]'
              : '[{"line":7,"title":"发现","reason":"依据"}]',
      }
    })
    const input = { path: repo, goal: '检查变量改动', agents: ['codex', 'claude'] }
    const { id, panel } = await service.call('review_preview', input)
    assert.equal(panel?.project, 'Project')
    const room = () => api('/tasks/' + id)
    assert.deepEqual((await api('/home')).tasks, [])
    const start = await service.call('review_start', { id })
    assert.equal(start.panel?.url, url + '/#' + id)
    assert.deepEqual(
      (await api('/projects'))[0].activity.map((x: any) => x.agent),
      input.agents,
    )
    const view = await room()
    assert.equal(view.task.project, 'Project')
    assert.equal(view.task.skillReview.phase, 'independent')
    assert.equal(view.runs.length, 0)
    assert.equal((await api('/home')).tasks[0].isReview, true)
    assert.deepEqual((await api('/home', undefined, guest)).tasks, [])
    await api('/tasks/' + id, undefined, guest, 404)
    await api('/tasks/' + id + '/actions', { action: 'cancel', revision: 1 }, alice, 409)
    await api('/tasks/' + id + '/people', { person: 'guest', scope: 'room' }, alice, 400)
    first.resolve()
    await until(async () => !!(await room()).task.skillReview.opinions[0])
    second.resolve()
    await until(async () => (await room()).task.skillReview.phase === 'cross')
    assert.equal((await api('/projects'))[0].activity.length, 1)
    last.resolve()
    const out = await service.call('review_status', { id, wait: true })
    assert.equal(out.state, 'done')
    assert.equal(out.panel?.state, 'synced')
    const complete = await room()
    assert.equal(complete.task.state, 'done')
    assert.equal(complete.task.skillReview.report, out.report)
    assert(!JSON.stringify(complete).includes('DIFF_ONLY_MARKER'))
    assert(!JSON.stringify(complete).includes(root))
    const f = complete.task.artifacts[0]
    const path = url + '/api/tasks/' + id + '/files/' + f.id
    assert.equal(await (await fetch(path, { headers: { cookie: alice } })).text(), out.report)
    assert.equal((await fetch(path, { headers: { cookie: guest } })).status, 404)
    const saved = complete.task.skillReview
    const replay = { ...saved, id, phase: 'independent', sequence: 1, goal: input.goal }
    const publish = (cfg: Config, data: object) =>
      deviceApi(cfg)('/local/skill-reviews', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(data),
      })
    await publish(laptop, replay)
    assert.equal((await room()).task.seq, complete.task.seq)
    await assert.rejects(publish(center, { ...replay, nodeId: center.id }), /设备/)
    await assert.rejects(publish(laptop, { ...replay, sequence: 99 }), /重放/)
    writeFileSync(join(repo, 'a.js'), 'const newest=42\n')
    assert.equal((await service.call('review_status', { id })).stale, true)
    assert.equal((await room()).task.skillReview.stale, true)
    assert.equal((await room()).task.artifacts.length, 1)
    await api('/tasks/' + id + '/archive', { archived: true })
    assert.equal((await api('/projects')).length, 0)
    assert((await api('/home')).tasks[0].archivedAt)
    await api('/tasks/' + id + '/archive', { archived: false })
    assert.equal((await api('/projects')).length, 1)

    let fail = true
    const retry = localReview(local, reviews, async (_agent, prompt) => {
      if (fail && _agent === 'claude') throw Error('本轮失败')
      return { text: prompt.includes('逐条复核') ? 'done' : '[]' }
    })
    const { id: rid } = await retry.call('review_preview', { ...input, path: unregistered })
    await retry.call('review_start', { id: rid })
    assert.equal((await retry.call('review_status', { id: rid, wait: true })).state, 'failed')
    assert.equal((await api('/tasks/' + rid)).task.state, 'waiting')
    fail = false
    await retry.call('review_retry', { id: rid })
    assert.equal((await retry.call('review_status', { id: rid, wait: true })).state, 'done')
    const restored = await api('/tasks/' + rid)
    assert.equal(restored.task.revision, 2)
    assert.equal(restored.task.project, 'unregistered')
    assert.equal((await api('/home')).devices.find((x: any) => x.id === laptop.id).workspaces.length, 1)
    const offline = localReview(join(root, 'unpaired'), reviews, async (_agent, prompt) => ({
      text: prompt.includes('逐条复核') ? 'report' : '[]',
    }))
    const { id: old } = await offline.call('review_preview', input)
    assert.equal((await offline.call('review_start', { id: old })).panel, undefined)
    await offline.call('review_status', { id: old, wait: true })
    await api('/tasks/' + old, undefined, alice, 404)
    assert.equal((await retry.call('review_status', { id: old, sync: true })).panel?.state, 'synced')
    assert.equal((await api('/tasks/' + old)).task.state, 'done')
    const { id: privateId } = await retry.call('review_preview', { ...input, localOnly: true })
    await retry.call('review_start', { id: privateId })
    await retry.call('review_status', { id: privateId, wait: true })
    await api('/tasks/' + privateId, undefined, alice, 404)

    writeFileSync(join(repo, 'a.js'), 'const DIFF_ONLY_MARKER=3\n')
    const cross = { ...input, hosts: ['local', 'Center'] }
    await assert.rejects(retry.call('review_preview', cross), /跨机/)
    const flag = '/devices/' + center.id + '/remote-review'
    await api(flag, { enabled: true }, guest, 403)
    await api(flag, { enabled: true })
    const { id: x } = await retry.call('review_preview', cross)
    await retry.call('review_start', { id: x })
    const remoteResult = await retry.call('review_status', { id: x, wait: true })
    assert.equal(remoteResult.state, 'done', JSON.stringify(remoteResult.errors))
    assert.equal(remote, 1)
    assert.equal((await api('/tasks/' + x)).task.skillReview.targets[1].nodeId, center.id)
    const { id: lead } = await retry.call('review_preview', { ...input, hosts: ['Center', 'local'] })
    await retry.call('review_start', { id: lead })
    const crossReport = await retry.call('review_status', { id: lead, wait: true })
    assert.equal(crossReport.report, '异机汇总', JSON.stringify(crossReport.errors))
    assert.equal(remote, 3)
    const multi = await retry.call('review_preview', {
      ...input,
      agents: ['codex', 'claude', 'codex'],
      hosts: ['local', 'local', 'Center'],
      rounds: 3,
    })
    await retry.call('review_start', { id: multi.id })
    const result = await retry.call('review_status', { id: multi.id, wait: true })
    assert.equal(result.state, 'done', JSON.stringify(result.errors))
    assert.equal(result.panel?.state, 'synced')
    assert.equal(remote, 6)
    const synced = (await api('/tasks/' + multi.id)).task.skillReview
    assert.equal(synced.targets[2].nodeId, center.id)
    assert.deepEqual(synced.exchanges, [
      ['done', 'done', '异机汇总'],
      ['done', 'done', '异机汇总'],
    ])
    const { id: y } = await retry.call('review_preview', cross)
    await api(flag, { enabled: false })
    await retry.call('review_start', { id: y })
    assert.equal((await retry.call('review_status', { id: y, wait: true })).state, 'failed')
    assert.equal(remote, 6)

    await hub.close()
    const { id: z } = await retry.call('review_preview', input)
    await retry.call('review_start', { id: z })
    const lost = await retry.call('review_status', { id: z, wait: true })
    assert.equal(lost.state, 'done')
    assert.equal(lost.panel?.state, 'pending')
    const queue = join(local, 'review-outbox')
    assert(existsSync(queue))
    hub = await build(root, tls)
    await hub.listen({ host: '127.0.0.1', port: Number(new URL(url).port) })
    await until(() => !readdirSync(queue).length)
    assert.equal((await api('/tasks/' + z)).task.skillReview.report, lost.report)
    assert.equal((await retry.call('review_status', { id: z })).panel?.state, 'synced')
    assert.equal((await api('/evolution')).settings.enabled, false)
  },
)
