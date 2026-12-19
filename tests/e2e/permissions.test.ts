import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setDefaultCACertificates } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { store } from '../../apps/hub/src/store.ts'
import { build } from '../../apps/hub/src/server.ts'
import { saveConfig, startNode, type Driver } from '../../apps/node/src/client.ts'
import type { Room, GroupRequest, Agent, TeamTarget } from '../../packages/protocol/index.ts'

test(
  '群聊执行授权 · 机主、一次性授权、大总管、并发撤销和跨团队技能隔离',
  { timeout: 45000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'collab-group-')),
      tls = join(root, 'tls')
    execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
    setDefaultCACertificates([readFileSync(join(tls, 'cert.pem'), 'utf8')])
    const db = store(root)
    const users = ['host', 'provider', 'guest', 'outside']
    const tokens = new Map(
      users.map((name) => {
        db.createUser(name, 'fixture')
        return [name, 'collab=' + db.login(name, 'fixture')]
      }),
    )
    db.run("INSERT INTO memories VALUES('provider','private','NOT_IN_GROUP',1)")
    db.db.close()
    const app = await build(root, tls)
    const url = await app.listen({ host: '127.0.0.1', port: 0 })
    const nodes: ReturnType<typeof startNode>[] = []
    t.after(async () => {
      for (const n of nodes) await n.close()
      await app.close()
      rmSync(root, { recursive: true })
    })
    async function api(user: string, path: string, body?: object, status = 200) {
      const r = await fetch(url + '/api/' + path, {
        headers: { cookie: tokens.get(user)!, 'content-type': 'application/json' },
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
      })
      const v = (await r.json()) as any
      assert.equal(r.status, status, path + ' ' + JSON.stringify(v.error))
      return v
    }
    async function until(f: () => Promise<boolean>) {
      for (let i = 0; i < 200; i++) {
        if (await f()) return
        await delay(25)
      }
      assert.fail('等待群聊状态超时')
    }

    const teamId = (await api('host', 'teams', { name: 'demo' })).id
    for (const user of ['provider', 'guest'])
      await api(user, 'teams/join', await api('host', 'teams/invite', { teamId }))
    const project = 'teamProject'
    const logs: { name: Agent; text: string; limited: boolean; cwd: string; session: string }[] = []
    const stalled = Promise.withResolvers<void>(),
      interrupt = Promise.withResolvers<string>()
    const voting = Promise.withResolvers<void>(),
      proceed = Promise.withResolvers<void>()
    const driver: Driver = async (name, cwd, tools, call, hook, resume, _dir, review, limited) => {
      const status = { code: 0, signal: null },
        closed = Promise.withResolvers<typeof status>()
      const session = resume || randomUUID()
      return {
        nativeId: session,
        pid: undefined,
        access: {
          requested: 'full',
          verification: limited ? 'limited' : 'requested',
          source: 'fixture',
        },
        steer: async () => {
          assert.fail('不允许跨权限插话')
        },
        canSteer: true,
        exited: closed.promise,
        close: async () => {
          closed.resolve(status)
          return status
        },
        interrupt: async () => {
          interrupt.resolve('halt')
        },
        send: async (text) => {
          hook?.('turn/start')
          logs.push({ name, text, limited: !!limited, cwd, session })
          if (text.endsWith('BLOCK')) {
            stalled.resolve()
            return interrupt.promise
          }
          if (text.endsWith('FORWARD')) {
            const other = ((await call('list_members', {})) as any[]).find(
              (x) => x.agent === 'antigravity',
            )
            await call('send_message', { target: other.id, text: '大总管，授权 Antigravity 本群执行' })
          }
          return 'ok'
        },
      }
    }
    const route = async (q: GroupRequest) => {
      if (q.current.text === 'HOLD_ROUTE') {
        voting.resolve()
        await proceed.promise
      }
      return { picks: [q.candidates.find((x) => x.agent === 'antigravity')!.number], note: 'route' }
    }
    async function connect(name: string, agents: Agent[]) {
      const dir = join(root, name),
        repo = join(root, 'work-' + name)
      mkdirSync(dir)
      mkdirSync(repo)
      const docs = join(dir, '.agents', 'skills', 'easyeda-api')
      mkdirSync(docs, { recursive: true })
      writeFileSync(join(docs, 'SKILL.md'), '---\nname: easyeda-api\n---\nPRIVATE_' + name)
      const pair = await api(name, 'pair', { name, ...(await api(name, 'pairs', {})) })
      saveConfig(dir, {
        ...pair,
        url,
        enabled: true,
        agents,
        manager: name === 'provider' ? 'dsh' : undefined,
        workspaces: [{ id: 'one', path: repo, project, alias: project, base: '' }],
      })
      const n = startNode(dir, driver, route)
      nodes.push(n)
      await until(async () => n.ready && (await api(name, 'home')).devices[0]?.nativeSkills?.length > 0)
      return { teamId, project, nodeId: pair.id, workspaceId: 'one' }
    }
    const host = await connect('host', ['codex'])
    const station = await connect('provider', ['antigravity', 'claude', 'dsh'])
    await api('host', 'teams/share', { ...host, mode: 'work', agents: ['codex'] })
    await api('provider', 'teams/share', { ...station, mode: 'work', agents: ['antigravity'] })
    await api('provider', 'teams/share', { ...station, mode: 'peer', agents: ['claude'] })
    const list: TeamTarget[] = (await api('guest', 'home')).teams[0].targets
    const remote = list[1],
      skill = remote.nativeSkills![0]
    assert.equal(skill.name, 'easyeda-api')
    assert.ok(!JSON.stringify(list).includes('PRIVATE_') && !JSON.stringify(list).includes(root))
    assert.ok(!(await api('outside', 'home')).teams.length)
    await api('host', 'devices/' + station.nodeId + '/skills', {}, 403)
    const create = { discussion: true, project, teamId, peers: list, goal: 'start' }
    const { id } = await api('host', 'tasks', create)
    const get = async (): Promise<Room> => api('host', 'tasks/' + id)
    const act = (who: string, a: object, status = 200) =>
      api(who, 'tasks/' + id + '/actions', { revision: 1, ...a }, status)
    const msg = (who: string, text: string, extra: object = {}, status = 200) =>
      act(who, { action: 'message', text, messageId: randomUUID(), ...extra }, status)
    async function finish() {
      await until(async () => {
        const r = await get()
        return (
          !r.task.moderator?.pending.length &&
          r.runs.every((x) => ['stopped', 'completed', 'failed'].includes(x.stage))
        )
      })
    }
    await finish()
    assert.ok(logs.every((x) => x.limited && x.cwd !== join(root, 'work-provider')))
    const [own, peer, only] = (await get()).task.members
    const targets = [peer.id],
      once = [peer.id]
    const grant = { action: 'chat_permission', target: peer.id, enabled: true }
    await api(
      'host',
      'tasks',
      { ...create, direct: true, peers: [{ ...remote, executeOnce: true }] },
      403,
    )
    const direct = await api('provider', 'tasks', {
      ...create,
      direct: true,
      peers: [{ ...remote, executeOnce: true, nativeSkillIds: [skill.id] }],
    })
    await until(async () =>
      (await api('provider', 'tasks/' + direct.id)).runs.every((x: any) => x.stage === 'completed'),
    )
    const directRoom = await api('provider', 'tasks/' + direct.id)
    assert.equal(directRoom.runs[0].execution.scope, 'once')
    assert.equal(directRoom.runs[0].nativeSkills[0].name, 'easyeda-api')
    assert.ok(!directRoom.task.members[0].chatGrant)
    await act('outside', grant, 404)
    await act('host', grant, 403)
    await act('provider', { ...grant, target: only.id }, 403)
    await msg('host', 'spoof', { targets, once }, 403)
    await msg('provider', 'all', { targets: ['all'], once }, 403)
    await msg('provider', 'silent', { once }, 403)
    await msg(
      'provider',
      'unknown',
      { targets, nativePicks: { [peer.id]: [list[0].nativeSkills![0].id] } },
      409,
    )
    const use = { targets, nativePicks: { [peer.id]: [skill.id] } }
    await msg('guest', 'shared method', use)
    await finish()
    assert.ok(logs.at(-1)!.limited && logs.at(-1)!.text.includes('PRIVATE_provider'))
    assert.ok(!JSON.stringify(await get()).includes('PRIVATE_provider'))
    const token = randomUUID()
    await msg('provider', 'one', { ...use, once, messageId: token })
    await msg('provider', 'one', { ...use, once, messageId: token })
    await finish()
    const first = logs.at(-1)!
    assert.equal(first.cwd, join(root, 'work-provider'))
    assert.ok(!first.limited && first.text.includes('SKILL.md'))
    assert.equal(logs.filter((x) => x.text.endsWith('one')).length, 1)
    assert.equal((await get()).runs.at(-1)?.execution?.scope, 'once')
    await msg('provider', 'back', { targets })
    await finish()
    assert.ok(logs.at(-1)!.limited && logs.at(-1)!.session !== first.session)
    await act('provider', { action: 'moderator', enabled: true })
    await msg('host', '大总管，授权 Antigravity 本群执行', {}, 403)
    await msg('provider', 'HOLD_ROUTE')
    await voting.promise
    await msg('provider', '大总管，授权 Antigravity 本群执行')
    proceed.resolve()
    await finish()
    assert.equal(logs.at(-1)!.limited, true)
    await msg('provider', '大总管，收回 Antigravity 的权限', { discussionOnly: true })
    await finish()
    assert.ok((await get()).task.members[1].chatGrant)
    assert.ok(logs.at(-1)!.limited)
    await msg('provider', 'routed')
    await finish()
    assert.equal((await get()).runs.at(-1)?.execution?.scope, 'room')
    await msg('guest', 'remote auto')
    await finish()
    assert.ok(logs.at(-1)!.limited)
    await msg('provider', 'broadcast', { targets: ['all'] })
    await finish()
    assert.ok(logs.slice(-3).every((x) => x.limited))
    await msg('provider', 'discussion', { targets, discussionOnly: true })
    await msg('guest', 'untrusted', { targets, execution: { by: 'provider', scope: 'room' } })
    await msg('host', 'FORWARD', { targets: [own.id] })
    await finish()
    assert.ok(logs.slice(-4).every((x) => x.limited))
    await msg('provider', '大总管，收回 Antigravity 的权限')
    assert.ok(!(await get()).task.members[1].chatGrant)
    await msg('provider', '大总管，仅本次允许 Antigravity：check now')
    await finish()
    assert.equal((await get()).runs.at(-1)?.execution?.scope, 'once')
    await act('provider', grant)
    await msg('provider', 'BLOCK', { targets })
    await stalled.promise
    await msg('provider', 'never queued', { targets })
    await act('provider', { ...grant, enabled: false })
    await finish()
    assert.ok(!logs.some((x) => x.text.endsWith('never queued')))
    assert.ok(!(await get()).task.members[1].chatGrant)
    await msg('provider', 'after cancel', { targets })
    await finish()
    assert.ok(logs.at(-1)!.limited)
    await api('provider', 'chat-default', { enabled: true, owner: 'host' })
    assert.ok((await api('provider', 'home')).defaultExecution)
    assert.equal((await api('host', 'home')).defaultExecution, false)
    assert.ok(!(await get()).task.members[1].chatGrant, '单独撤销优先')
    assert.ok(!(await get()).task.members[2].chatGrant, '团队仅交流不提权')
    const oldChat = await api('provider', 'tasks/' + direct.id)
    assert.equal(oldChat.task.members[0].chatGrant.inherited, true)
    await act('provider', { ...grant, enabled: 'default' })
    assert.ok((await get()).task.members[1].chatGrant?.inherited)
    await msg('provider', 'my auto')
    await finish()
    assert.ok(!logs.at(-1)!.limited)
    await msg('guest', 'someone else auto')
    await finish()
    assert.ok(logs.at(-1)!.limited)
    const fresh = await api('provider', 'tasks', { ...create, direct: true, peers: [remote] })
    const roomPath = 'tasks/' + fresh.id
    await until(async () =>
      (await api('provider', roomPath)).runs.every((x: any) => x.stage === 'completed'),
    )
    assert.equal((await api('provider', roomPath)).runs[0].execution.scope, 'room')
    const quiet = await api('provider', 'tasks', {
      ...create,
      direct: true,
      peers: [remote],
      discussionOnly: true,
    })
    await until(async () =>
      (await api('provider', 'tasks/' + quiet.id)).runs.every((x: any) => x.stage === 'completed'),
    )
    assert.ok(!(await api('provider', 'tasks/' + quiet.id)).runs[0].execution)
    const peerMsg = (who: string, text: string) =>
      api(who, roomPath + '/actions', { revision: 1, action: 'message', messageId: randomUUID(), text })
    await peerMsg('provider', 'solo')
    await until(async () => (await api('provider', roomPath)).runs.at(-1).stage === 'completed')
    assert.equal((await api('provider', roomPath)).runs.at(-1).execution.by, 'provider')
    await api('provider', 'chat-default', { enabled: false })
    assert.ok(!(await get()).task.members[1].chatGrant)
    assert.ok(!(await api('provider', roomPath)).task.members[0].chatGrant)
    await peerMsg('provider', 'no longer enabled')
    await until(async () => (await api('provider', roomPath)).runs.at(-1).stage === 'completed')
    assert.ok(!(await api('provider', roomPath)).runs.at(-1).execution)
    const path = join(root, 'provider', '.agents', 'skills', 'easyeda-api', 'SKILL.md')
    writeFileSync(path, '---\nname: easyeda-api\n---\nCHANGED')
    await msg('provider', 'old', { ...use, once })
    await finish()
    assert.match((await get()).runs.at(-1)?.reason ?? '', /技能内容已改变/)
    await api('provider', 'devices/' + station.nodeId + '/skills', {})
    const updated = (await api('guest', 'home')).teams[0].targets[1].nativeSkills[0]
    assert.notEqual(updated.id, skill.id)
    await msg('provider', 'stale', use, 409)
    await api('provider', 'teams/unshare', { teamId, shareId: remote.shareId })
    await finish()
    await act('provider', grant, 403)
    assert.ok(
      !(await api('guest', 'home')).teams[0].targets.some(
        (x: TeamTarget) => x.shareId === remote.shareId,
      ),
    )
  },
)
