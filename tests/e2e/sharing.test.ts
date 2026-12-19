import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setDefaultCACertificates } from 'node:tls'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { store } from '../../apps/hub/src/store.ts'
import { build } from '../../apps/hub/src/server.ts'
import { saveConfig, startNode, type Driver } from '../../apps/node/src/client.ts'
import type { Agent, Room } from '../../packages/protocol/index.ts'

test('平级交流，同机和跨机记忆，跨账号协作与撤销', { timeout: 40000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'collab-share-'))
  const tls = join(root, 'tls')
  execFileSync('scripts/cert.sh', [], { env: { ...process.env, COLLAB_TLS: tls } })
  setDefaultCACertificates([readFileSync(join(tls, 'cert.pem'), 'utf8')])
  const db = store(root)
  db.createUser('alice', 'secret')
  db.createUser('bob', 'secret')
  const alice = 'collab=' + db.login('alice', 'secret')
  const bob = 'collab=' + db.login('bob', 'secret')
  db.db.close()
  const app = await build(root, tls)
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const nodes: ReturnType<typeof startNode>[] = []
  t.after(async () => {
    for (const n of nodes) await n.close()
    await app.close()
    rmSync(root, { recursive: true })
  })
  const req = (cookie: string, path: string, body?: object) =>
    fetch(url + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  async function api(cookie: string, path: string, body?: object, status = 200) {
    const res = await req(cookie, path, body)
    const data = (await res.json()) as any
    assert.equal(res.status, status, JSON.stringify(data))
    return data
  }
  async function until(f: () => Promise<boolean>) {
    for (let i = 0; i < 160; i++) {
      if (await f()) return
      await delay(50)
    }
    assert.fail('回执超时')
  }
  const seen: { machine: string; kind: Agent; text: string }[] = []
  async function add(cookie: string, machine: string, agents: Agent[]) {
    const pair = await api(cookie, '/pair', { name: machine, ...(await api(cookie, '/pairs', {})) })
    const dir = join(root, machine)
    mkdirSync(dir)
    writeFileSync(join(dir, 'MEMORY.md'), 'LOCAL_FILE_' + machine)
    saveConfig(dir, {
      ...pair,
      url,
      agents,
      enabled: true,
      workspaces: [{ id: machine, project: 'same', alias: machine, path: dir, base: '' }],
    })
    const driver: Driver = async (kind, cwd, tools, invoke, hook) => {
      const exited = Promise.withResolvers<{ code: number | null; signal: string | null }>()
      const status = { code: 0, signal: null }
      return {
        nativeId: randomUUID(),
        access: { requested: 'full', verification: 'requested', source: 'test' },
        pid: undefined,
        canSteer: false,
        steer: async () => {},
        interrupt: async () => {},
        close: async () => {
          exited.resolve(status)
          return status
        },
        exited: exited.promise,
        send: async (text) => {
          seen.push({ machine, kind, text })
          hook?.('turn/start')
          assert.ok(
            !tools.some((t) =>
              ['delegate', 'submit_result', 'submit_for_acceptance', 'run_action'].includes(t.name),
            ),
          )
          if (text.endsWith('ASK') && kind === 'codex') {
            await invoke('save_project_memory', {
              scope: 'project',
              label: 'accepted',
              value: 'VALUE_FROM_A',
            })
            const members = (await invoke('list_members', {})) as any[]
            await invoke('send_message', {
              target: members.find((m) => m.agent === 'dsh').id,
              text: 'CHECK_MEMORY',
            })
          }
          if (text.endsWith('CHECK_MEMORY')) {
            const { knowledge } = (await invoke('read_project_memory', {})) as any
            assert.ok(knowledge.some((n: any) => n.value === 'VALUE_FROM_A'))
          }
          return 'answer-' + kind
        },
      }
    }
    nodes.push(startNode(dir, driver))
    return { nodeId: pair.id, workspaceId: machine, agent: agents[0] }
  }
  const a = await add(alice, 'machineA', ['codex', 'zcode'])
  const b = await add(alice, 'machineB', ['dsh'])
  const c = await add(bob, 'machineC', ['claude'])
  await until(async () => nodes.every((n) => n.ready))
  const shared = await api(alice, '/knowledge', {
    project: 'same',
    label: 'policy',
    value: 'PROJECT_VALUE',
    scope: 'project',
  })
  await api(alice, '/knowledge', {
    project: 'same',
    label: 'machine',
    ...a,
    value: 'ONLY_A',
    scope: 'folder',
  })
  await api(
    alice,
    '/knowledge',
    { project: 'same', label: 'policy', value: 'old', scope: 'project' },
    409,
  )
  assert.equal((await api(bob, '/knowledge?project=same')).length, 0)
  assert.equal((await api(alice, '/knowledge?project=another')).length, 0)
  await api(bob, '/knowledge?owner=alice&project=same', undefined, 403)
  const peers = [a, { ...a, agent: 'zcode' }, b]
  const create = { discussion: true, project: 'same', goal: 'ASK', peers }
  const { id } = await api(alice, '/tasks', create)
  const path = '/tasks/' + id
  const get = async () => (await api(alice, path)) as Room
  const action = (cookie: string, a: object, status = 200) =>
    api(cookie, path + '/actions', { revision: 1, messageId: randomUUID(), ...a }, status)
  async function finish() {
    await until(async () => {
      const r = await get()
      assert.ok(
        !r.runs.find((j) => j.stage === 'failed'),
        r.runs.find((j) => j.stage === 'failed')?.reason,
      )
      return r.runs.every((j) => ['stopped', 'completed'].includes(j.stage))
    })
  }
  await finish()
  const r = await get()
  assert.ok(r.task.members.every((m) => m.role === 'peer'))
  assert.equal(r.task.assignments.length, 0)
  assert.equal(r.runs.length, 4)
  for (const item of seen) {
    assert.match(item.text, /PROJECT_VALUE/)
    assert.ok(item.text.includes('LOCAL_FILE_' + item.machine))
    assert.equal(item.text.includes('ONLY_A'), item.machine === 'machineA')
    assert.equal(item.text.includes('LOCAL_FILE_machineA'), item.machine === 'machineA')
  }
  assert.match(seen.find((i) => i.text.endsWith('CHECK_MEMORY'))!.text, /VALUE_FROM_A/)
  assert.ok(!JSON.stringify(r).includes('LOCAL_FILE'))
  await action(alice, { action: 'message', text: 'SECOND' })
  await finish()
  assert.equal(
    seen.filter((i) => i.text.endsWith('SECOND') && i.text.includes('answer-codex')).length,
    3,
  )
  await action(alice, { action: 'accept', artifacts: [] }, 409)
  await api(bob, path, undefined, 404)
  const invite = await api(alice, path + '/people', { person: 'bob', scope: 'room' })
  await api(alice, '/accept-invite', { code: invite.code }, 403)
  await api(bob, '/accept-invite', { code: invite.code })
  await api(bob, '/accept-invite', { code: invite.code }, 403)
  assert.equal((await api(bob, path)).knowledge, undefined)
  assert.equal((await api(bob, '/home')).tasks.length, 1)
  await action(bob, { action: 'cancel' }, 403)
  await action(bob, { action: 'handoff', ...c }, 403)
  await action(bob, { action: 'message', target: r.task.members[0].id, text: 'not allowed' }, 403)
  const before = seen.length
  await action(bob, { action: 'message', text: 'can chat' })
  assert.equal(seen.length, before)
  assert.equal((await get()).events.at(-1)!.actor, 'bob')
  await action(bob, { action: 'bring', ...a }, 403)
  await action(bob, { action: 'bring', ...c })
  await finish()
  const guest = (await get()).task.members.at(-1)!
  assert.equal(guest.sponsor, 'bob')
  assert.doesNotMatch(seen.at(-1)!.text, /PROJECT_VALUE|ONLY_A/)
  await action(alice, { action: 'message', target: guest.id, text: 'guest-question' })
  await finish()
  assert.equal(seen.at(-1)?.machine, 'machineC')
  await action(alice, { action: 'offer', target: r.task.members[1].id, enabled: true })
  await action(bob, { action: 'message', target: r.task.members[1].id, text: 'question' })
  await finish()
  assert.equal(seen.at(-1)?.kind, 'zcode')
  const project = await api(alice, path + '/people', { person: 'bob', scope: 'project' })
  await api(bob, '/accept-invite', { code: project.code })
  assert.deepEqual((await api(bob, '/home')).sharedProjects, [{ owner: 'alice', project: 'same' }])
  const notes = await api(bob, '/knowledge?owner=alice&project=same')
  assert.equal(notes.length, 2)
  assert.ok(!JSON.stringify(notes).includes('ONLY_A'))
  await api(
    bob,
    '/knowledge',
    { scope: 'folder', project: 'same', owner: 'alice', label: 'bad', ...a, value: 'leak' },
    403,
  )
  await api(bob, '/knowledge', {
    scope: 'project',
    project: 'same',
    owner: 'alice',
    label: 'policy',
    value: 'TOGETHER',
    version: shared.version,
  })
  await api(
    alice,
    '/knowledge',
    { scope: 'project', project: 'same', label: 'policy', value: 'stale', version: shared.version },
    409,
  )
  await action(alice, { action: 'message', target: guest.id, text: 'check project' })
  await finish()
  assert.match(seen.at(-1)!.text, /TOGETHER/)
  assert.doesNotMatch(seen.at(-1)!.text, /ONLY_A/)
  const another = await api(alice, '/tasks', { ...create, goal: 'another' })
  await api(bob, '/tasks/' + another.id)
  await api(bob, '/tasks/' + (await api(alice, '/home')).generalId, undefined, 404)
  await api(alice, path + '/people', { person: 'bob', scope: 'project', action: 'remove' })
  await api(bob, path, undefined, 404)
  await api(bob, '/tasks/' + another.id, undefined, 404)
  assert.deepEqual((await api(bob, '/home')).sharedProjects, [])
  await api(bob, '/knowledge?project=same&owner=alice', undefined, 403)
  await finish()
  assert.equal((await get()).task.members.at(-1)?.binding, 'retired')
  const signup = await api(alice, path + '/people', { person: 'new-user', scope: 'room' })
  await api('', '/login', { name: 'wrong-user', password: 'sample', code: signup.code }, 403)
  await api('', '/login', { name: 'wrong-user', password: 'sample' }, 401)
  const login = await req('', '/login', { name: 'new-user', password: 'sample', code: signup.code })
  const fresh = login.headers.get('set-cookie')!.split(';')[0]
  assert.equal((await api(fresh, '/home')).tasks.length, 1)
  await action(alice, { action: 'end' })
  assert.equal((await get()).task.state, 'done')
})
