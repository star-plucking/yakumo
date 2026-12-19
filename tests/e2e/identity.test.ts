import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { setDefaultCACertificates } from 'node:tls'
import { store } from '../../apps/hub/src/store.ts'
import { build } from '../../apps/hub/src/server.ts'
import { saveConfig, startNode, type Driver } from '../../apps/node/src/client.ts'
import type { Bot, Room, TeamTarget } from '../../packages/protocol/index.ts'

test(
  '固定角色跨客户端隔离，机主笔记重连保留且不随房间、团队或分身传播',
  { timeout: 45000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'yakumo-identity-'))
    const tls = join(root, 'tls'),
      dir = join(root, 'node'),
      src = join(root, 'src')
    mkdirSync(dir)
    mkdirSync(src)
    execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
    setDefaultCACertificates([readFileSync(join(tls, 'cert.pem'), 'utf8')])
    const db = store(root)
    function account(name: string) {
      db.createUser(name)
      return 'collab=' + db.createSession(name, 1)
    }
    const owner = account('owner'),
      other = account('other')
    db.db.close()
    const app = await build(root, tls)
    const url = await app.listen({ host: '127.0.0.1', port: 0 })
    async function api(path: string, body?: object, cookie = owner, status = 200) {
      const response = await fetch(url + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = (await response.json()) as any
      assert.equal(response.status, status, path + ' ' + (data.error ?? ''))
      return data
    }
    async function wait(condition: () => Promise<boolean>) {
      for (let i = 0; i < 250; i++) {
        if (await condition()) return
        await delay(30)
      }
      assert.fail('等待助手或任务超时')
    }
    const pair = await api('pair', { name: '测试机', ...(await api('pairs', {})) })
    const project = 'Demo'
    const base = { project, nodeId: pair.id, workspaceId: 'w' }
    saveConfig(dir, {
      ...pair,
      url,
      enabled: true,
      agents: ['codex', 'claude'],
      workspaces: [{ id: 'w', alias: 'repo', project, base: '', path: src }],
    })
    const calls: { agent: string; thread: string; prompt: string; fork: boolean }[] = []
    let delayedThread = ''
    const closing = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const driver: Driver = async (agent, _cwd, tools, _call, hook, resume) => {
      const thread = resume || randomUUID()
      const status = { code: 0, signal: null }
      const exit = Promise.withResolvers<typeof status>()
      return {
        nativeId: thread,
        pid: undefined,
        canSteer: false,
        access: { requested: 'full', verification: 'requested', source: 'fixture' },
        steer: async () => {},
        interrupt: async () => {},
        exited: exit.promise,
        close: async () => {
          if (thread === delayedThread) {
            closing.resolve()
            await release.promise
          }
          exit.resolve(status)
          return status
        },
        send: async (prompt) => {
          hook?.('turn/start')
          calls.push({ agent, thread, prompt, fork: tools.some((tool) => tool.name === 'fork_codex') })
          return 'ok'
        },
      }
    }
    let node = startNode(dir, driver)
    t.after(async () => {
      await node.close()
      await app.close()
      rmSync(root, { recursive: true })
    })
    await wait(async () => node.ready)
    const role = async (agent: string, name: string) => {
      const x = { ...base, agent }
      const { id } = await api('bots', { ...x, name, duty: name + '职责' })
      return { ...x, botId: id }
    }
    const author = await role('claude', '编写')
    const critic = await role('claude', '复核')
    const coder = await role('codex', '开发')
    const claude = { ...base, agent: 'claude' },
      codex = { ...base, agent: 'codex' }
    const wrong = { ...author, agent: 'codex' }
    const notes = 'ONLY_ON_OWNER_NODE_' + randomUUID()
    const read = (x: object) => api('identity/notes', x).then((x) => x.value)
    assert.equal(await read(author), '')
    assert.equal((await api('identity/notes', { ...author, value: notes })).value, notes)
    for (const target of [critic, coder, claude, codex]) assert.equal(await read(target), '')
    for (const path of ['identity', 'identity/notes']) {
      await api(path, wrong, owner, 403)
      await api(path, { ...author, owner: 'owner' }, other, 403)
    }
    await api('identity/notes', { ...author, value: 'overwrite' }, other, 403)
    await api('tasks', { ...wrong, goal: '错误客户端' }, owner, 403)
    assert.notEqual((await api('identity', claude)).id, (await api('identity', codex)).id)
    const { id } = await api('identity', author)
    assert.equal(id, author.botId)
    async function run(body: object, who = owner) {
      const { id } = await api('tasks', { project, ...body }, who)
      let room: Room
      await wait(async () => {
        room = await api('tasks/' + id, undefined, who)
        for (const job of room.runs) assert.notEqual(job.stage, 'failed', job.reason)
        return !!room.runs.length && room.runs.every((job) => job.stage === 'completed')
      })
      assert.ok(!JSON.stringify(room!).includes(notes))
      return room!.task
    }
    const direct = { discussion: true, direct: true, goal: '私有问题' }
    const first = await run({ ...direct, peers: [author] })
    assert.match(calls[0].prompt, /编写职责/)
    const original = (await api('identity', author)).inbox
    assert.equal(original.length, 1)
    assert.equal(original[0].taskId, first.id)
    assert.equal(original[0].direct, true)
    assert.equal(original[0].last, 'completed')
    assert.ok(original[0].received > 0)
    assert.deepEqual((await api('identity', critic)).inbox, [])
    await api('bots', { id, name: '设计', duty: '更新后的职责' })
    await api('bots', { id, name: '盗用', duty: '越权' }, other, 404)
    await node.close()
    node = startNode(dir, driver)
    await wait(async () => node.ready)
    const renamed = ((await api('home')).bots as Bot[]).find((x) => x.id === id)!
    assert.equal(renamed.name, '设计')
    assert.equal(renamed.agent, 'claude')
    assert.equal(await read(author), notes)
    assert.deepEqual((await api('identity', author)).inbox, original)
    const second = await run({ ...direct, peers: [author] })
    assert.equal(second.members[0].bot?.name, '设计')
    assert.notEqual(calls[0].thread, calls[1].thread)
    assert.match(calls[1].prompt, /更新后的职责/)
    assert.equal((await api('tasks/' + first.id)).task.members[0].bot.name, '编写')
    const alternate = await run({ ...direct, peers: [critic] })
    assert.equal((await api('identity', critic)).inbox[0].taskId, alternate.id)
    assert.doesNotMatch(calls[2].prompt, /更新后的职责/)
    const fork = { name: '临时助手', goal: '核对实现' }
    await api('tasks', { ...author, goal: '不可分身', forks: [fork] }, owner, 403)
    await api('tasks', { project, ...direct, peers: [{ ...author, fork }] }, owner, 403)
    const split = await run({ ...direct, peers: [coder, { ...coder, fork }] })
    assert.equal(split.members[1].bot?.temporary, true)
    assert.equal(split.members[1].bot?.sourceBotId, coder.botId)
    assert.deepEqual((await api('identity', codex)).inbox, [])
    const teamId = (await api('teams', { name: '开发团队' })).id
    await api('teams/join', await api('teams/invite', { teamId }), other)
    await api('teams/share', {
      ...base,
      teamId,
      mode: 'work',
      agents: ['bot:' + id, 'bot:' + coder.botId],
      allowForks: true,
    })
    const home = await api('home', undefined, other)
    const targets = home.teams[0].targets as TeamTarget[]
    assert.equal(targets.length, 2)
    const shared = targets.find((x) => x.botId === id)!
    assert.equal(shared.agent, 'claude')
    assert.equal(shared.botName, '设计')
    assert.equal(shared.allowForks, false)
    assert.equal(targets.find((x) => x.botId === coder.botId)?.allowForks, true)
    await api('identity', shared, other, 403)
    await api('identity/notes', shared, other, 403)
    await api('identity/notes', { ...shared, value: '越权' }, other, 403)
    await api('tasks', { ...shared, goal: '不允许分身', forks: [fork] }, other, 403)
    await api('tasks', { ...shared, botId: critic.botId, goal: '未共享的角色' }, other, 403)
    const sharedTask = await run({ ...shared, goal: '同事派工' }, other)
    assert.equal(sharedTask.members[0].bot?.id, id)
    assert.equal(calls.at(-1)?.agent, 'claude')
    assert.equal(calls.at(-1)?.fork, false)
    assert.match(calls.at(-1)!.prompt, /更新后的职责/)
    assert.doesNotMatch(calls.at(-1)!.prompt, /私有问题/)
    const history = await api('identity', author)
    assert.deepEqual(
      history.inbox.map((x: { taskId: string }) => x.taskId).sort(),
      [first.id, second.id, sharedTask.id].sort(),
    )
    assert.equal(history.inbox.find((x: { taskId: string }) => x.taskId === sharedTask.id).direct, false)
    assert.ok(!JSON.stringify([history, home, calls]).includes(notes))
    assert.equal(await read(author), notes)
    await api('identity/notes', { ...author, value: '' })
    assert.equal(await read(author), '')
    delayedThread = calls[1].thread
    await api('tasks/' + second.id + '/actions', { action: 'end', revision: 1 })
    await closing.promise
    const shutdown = node.close()
    release.resolve()
    await shutdown
    node = startNode(dir, driver)
    await wait(async () => node.ready)
    await wait(async () => (await api('tasks/' + second.id)).runs.at(-1).stage === 'stopped')
  },
)
