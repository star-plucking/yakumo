import { contacts } from './contacts.ts'
import { invitations, sendInvitation, respondInvitation } from './invitations.ts'
import { receiveSkillReview, reviewTargets } from './skill-reviews.ts'
import {
  reviewPhase,
  reviewProgress,
  skillReviewPrompt,
  type SkillUpdate,
} from '../../../packages/protocol/skill-review.ts'
import { evolution, target } from './evolution.ts'
import { settings, bundle } from './core.ts'
import { research } from './research.ts'
import type { Ask } from '../../../packages/protocol/coordination.ts'
import { learningList, decideLearning } from './learning.ts'
import Fastify, { type FastifyRequest } from 'fastify'
import websocket from '@fastify/websocket'
import serveStatic from '@fastify/static'
import type { WebSocket } from 'ws'
import { randomBytes, randomUUID as uid } from 'node:crypto'
import { directories } from './directories.ts'
import { uploads, uploadScope, range } from './uploads.ts'
import type { FileInfo } from '../../../packages/protocol/index.ts'
import { readFileSync, createReadStream, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { check, hash, store, str, token, strings } from './store.ts'
import { localServices, metadata } from './local.ts'
import { nodeBridge } from './bridge.ts'
import { library, editSkill } from './skills.ts'
import { catalogFor } from './native-skills.ts'
import { draftScope } from './message-files.ts'
import { projectOverview } from './projects.ts'
import { rooms } from './rooms.ts'
import { projectSnapshot, inspectReview, patchOriginals } from './review-project.ts'
import { participants } from './group-chat.ts'
import { history, notes } from './identity.ts'
import { bots, saveBot } from './bots.ts'
import { agents as kinds, approvedTurn } from '../../../packages/protocol/index.ts'
import { generalRoom, memories } from './general.ts'
import { knowledge, editKnowledge } from './knowledge.ts'
import { invitePerson, acceptPerson, people, revokePerson } from './people.ts'
import { invite, attach } from './invites.ts'
import {
  createTeam,
  teamInfo,
  teamTicket,
  joinTeam,
  inviteTeam,
  myTeams,
  teammates,
  teamMembers,
  sharesFor,
  teamPermission,
} from './teams.ts'
import type { Task, Device, Command, Receipt, TeamShare } from '../../../packages/protocol/index.ts'

export async function build(root: string, tls: string) {
  const s = store(root)
  const hub = Fastify({
    https: { cert: readFileSync(join(tls, 'cert.pem')), key: readFileSync(join(tls, 'key.pem')) },
    bodyLimit: 16 * 1024 * 1024,
  })
  await hub.register(websocket, { options: { maxPayload: 1024 * 1024 } })
  hub.get('/downloads/collab-linux-x64.tar.gz', (_req, reply) => {
    const path = resolve(import.meta.dirname, '../../../.data/releases/collab-linux-x64.tar.gz')
    check(existsSync(path), '请在中心机生成助手安装包', 404)
    return reply
      .type('application/gzip')
      .header('Content-Disposition', 'attachment; filename="collab-linux-x64.tar.gz"')
      .send(createReadStream(path))
  })
  hub.get('/downloads/yakumo-review-linux-x64.tar.gz', (_req, reply) => {
    const path = resolve(import.meta.dirname, '../../../dist/yakumo-review-linux-x64.tar.gz')
    check(existsSync(path), '请在中心机运行 scripts/package-review.sh', 404)
    return reply
      .type('application/gzip')
      .header('Content-Disposition', 'attachment; filename="yakumo-review-linux-x64.tar.gz"')
      .send(createReadStream(path))
  })
  const dist = resolve(import.meta.dirname, '../../web/dist')
  if (existsSync(dist)) await hub.register(serveStatic, { root: dist })
  const agents = new Map<string, { ws: WebSocket; sent: Set<string>; owner: string }>()
  const local = localServices(s)
  const bridge = nodeBridge(agents)
  const browsers = new Map<WebSocket, { owner: string; key: string }>()
  const room = rooms(s, (id) => agents.has(id))
  hub.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) =>
    done(null, body),
  )
  hub.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => {
    if (!error.statusCode) console.error(error.message)
    reply
      .code(error.statusCode ?? 500)
      .send({ error: error.statusCode ? error.message : '中心服务错误' })
  })
  hub.addHook('onRequest', async (req) => {
    if (req.headers.origin)
      check(req.headers.origin === 'https://' + req.headers.host, '来源不匹配', 403)
  })
  function session(key: string) {
    return s.one('SELECT owner FROM sessions WHERE key=? AND expires>?', key, Date.now())?.owner as
      string | undefined
  }
  const cookieOf = (req: FastifyRequest) =>
    req.headers.cookie?.match(/(?:^|; *)collab=([a-f0-9]+)/)?.[1] ?? ''
  const keyOf = (req: FastifyRequest) => hash(cookieOf(req))
  const loginCookie = (key: string, days: number) =>
    'collab=' + key + '; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=' + days * 86400
  function user(req: FastifyRequest) {
    const owner = session(keyOf(req))
    check(owner, '请先登录', 401)
    return owner
  }
  function registered(key: string) {
    const [d] = s.all<Device>('SELECT data FROM devices WHERE key=?', hash(key))
    check(d, '设备授权无效', 403)
    return d
  }
  function auth(req: FastifyRequest) {
    const d = registered(req.headers.authorization?.replace(/^Bearer /, '') ?? '')
    check(d.enabled, '设备已撤销', 403)
    return d
  }
  function ownerOf(d: Device) {
    return String(s.one('SELECT owner FROM devices WHERE id=?', d.id)!.owner)
  }
  function update(d: Device) {
    s.run('UPDATE devices SET data=? WHERE id=?', JSON.stringify(d), d.id)
  }
  function runtimes(d: Device, msg: any) {
    d.runtimes = msg.runtimes
      .filter((r: any) => kinds.includes(r.kind))
      .map((r: any) => ({
        kind: r.kind,
        version: str(r.version),
        blocked: r.blocked ? str(r.blocked, 64) : undefined,
        delivery: r.kind === 'codex' ? 'steer' : 'queue',
      }))
    d.manager = d.runtimes.find((r) => !r.blocked && r.kind === msg.manager)?.kind
  }
  function notify(owner: string) {
    const viewers = new Set([
      owner,
      ...(owner.startsWith('@team:') ? teamMembers(s, owner) : teammates(s, owner)),
      ...s.db
        .prepare('SELECT person FROM shares WHERE owner=? UNION SELECT owner FROM shares WHERE person=?')
        .all(owner, owner)
        .map((x) => String(x.person)),
    ])
    refresh(viewers)
  }
  function refresh(viewers: Set<string>) {
    for (const [ws, b] of browsers)
      if (viewers.has(b.owner)) {
        if (session(b.key) !== b.owner) ws.close(4001)
        else ws.send('refresh')
      }
  }
  const ask =
    (owner: string): Ask =>
    async (ref, prompt, signal, web = false) => {
      signal.throwIfAborted()
      const device = target(s, owner, ref)
      const id = uid()
      const stop = () => void bridge.ask(device.nodeId, 'consult.stop', { id }).catch(() => {})
      signal.addEventListener('abort', stop, { once: true })
      try {
        const result = await bridge.ask(
          device.nodeId,
          'consult',
          { ...device, owner, prompt, web, id },
          300000,
          signal,
        )
        signal.throwIfAborted()
        target(s, owner, ref)
        return { text: str(result.text, 160000), tokens: result.tokens }
      } finally {
        signal.removeEventListener('abort', stop)
      }
    }
  const lab = evolution(s, ask, (id) => agents.has(id), notify)
  const investigation = research(s, ask, notify)
  const choosing = new Set<string>()
  let closing = false
  async function choose(t: Task) {
    const mod = t.moderator!
    try {
      const { request, ids } = room.chat.plan(t)
      const decision = ids.length
        ? await bridge.ask(
            mod.nodeId,
            'group.choose',
            { owner: mod.owner, version: mod.version, request },
            100000,
          )
        : { picks: [], note: '暂无在线且可参与的智能体。' }
      if (!closing) s.transaction(() => room.chat.finish(t, decision, ids))
    } catch {
      if (!closing) s.transaction(() => room.chat.finish(t))
    } finally {
      choosing.delete(t.id)
      if (!closing) {
        notify(t.owner)
        dispatch()
      }
    }
  }
  const verifying = new Map<string, AbortController>()
  function dispatch() {
    const jobs = room.plans.checks()
    for (const [id, controller] of verifying) if (!jobs.some((x) => x.key === id)) controller.abort()
    for (const job of jobs) {
      if (verifying.has(job.key)) continue
      const controller = new AbortController()
      verifying.set(job.key, controller)
      void ask(job.owner)(job.target, job.prompt, controller.signal)
        .then((result) => {
          const verdict = JSON.parse(result.text)
          const reason = str(verdict.reason, 1500)
          if (!closing && !controller.signal.aborted)
            mutate(job.owner, () => room.plans.verify(job, verdict.status, reason))
        })
        .catch((error) => {
          if (!closing && !controller.signal.aborted)
            mutate(job.owner, () =>
              room.plans.verify(job, 'human', '复核未通过 · ' + error.message.slice(0, 200)),
            )
        })
        .finally(() => verifying.delete(job.key))
    }
    lab.kick()
    for (const t of s.all<Task>(
      "SELECT data FROM tasks WHERE json_array_length(data,'$.moderator.pending')>0",
    )) {
      if (choosing.has(t.id) || !agents.has(t.moderator!.nodeId)) continue
      choosing.add(t.id)
      void choose(t)
    }
    for (const [id, peer] of agents) {
      const device = s.devices(peer.owner).find((d) => d.id === id)
      if (!device?.enabled) continue
      const pending = s.all<Command>(
        `SELECT command AS data FROM commands WHERE node=? AND json_extract(run,'$.stage')='queued' ORDER BY rowid`,
        id,
      )
      for (const cmd of pending) {
        if (peer.sent.has(cmd.commandId)) continue
        const t = s.load(cmd.taskId)
        const m = t.members.find((m) => m.id === cmd.memberId)
        if (
          cmd.type === 'run.start' &&
          (!s.canRead(peer.owner, t) ||
            t.revision !== cmd.revision ||
            !m ||
            m.binding === 'retired' ||
            !approvedTurn(t, m, cmd) ||
            (cmd.execution &&
              (!device.chatPermissions ||
                device.paused ||
                (t.teamId && teamPermission(s, t, m, device)?.mode !== 'work'))) ||
            (t.teamId && (device.paused || !teamPermission(s, t, m, device))) ||
            ['done', 'stopping', 'cancelled'].includes(t.state))
        ) {
          s.transaction(() =>
            room.receipt(
              room.devices(peer.owner).find((d) => d.id === id)!,
              { id: uid(), commandId: cmd.commandId, stage: 'failed', text: '任务已结束或版本已过期' },
            ),
          )
          continue
        }
        peer.sent.add(cmd.commandId)
        peer.ws.send(JSON.stringify(cmd))
      }
    }
  }
  function mutate<T>(owner: string, fn: () => T) {
    const cursor = s.one('SELECT coalesce(max(rowid),0) AS n FROM events')!.n
    const value = s.transaction(() => {
      const result = fn()
      room.plans.advance()
      return result
    })
    const changes = s.db
      .prepare(
        `SELECT e.task,e.seq,json_extract(e.data,'$.kind') AS kind,t.owner,json_extract(t.data,'$.project') AS project
      FROM events e JOIN tasks t ON t.id=e.task
      WHERE e.rowid>? AND json_extract(e.data,'$.kind') IN ('review','done','failed','unknown','waiting','limit')
        AND json_extract(t.data,'$.general') IS NOT 1 AND json_extract(t.data,'$.discussion') IS NOT 1
        AND NOT EXISTS(SELECT 1 FROM archives a WHERE a.task=t.id AND a.person=t.owner)
      ORDER BY e.rowid`,
      )
      .all(cursor)
    for (const change of new Map(changes.map((c) => [c.task, c])).values()) {
      for (const [node, peer] of agents) {
        if (
          peer.owner !== change.owner ||
          peer.ws.readyState !== 1 ||
          !s.devices(peer.owner).some((d) => d.enabled && d.chatFiles && d.id === node)
        )
          continue
        peer.ws.send(
          JSON.stringify({
            type: 'task.notice',
            taskId: change.task,
            project: change.project,
            kind: change.kind,
            seq: change.seq,
          }),
        )
      }
    }
    dispatch()
    notify(owner)
    return value ?? { ok: true }
  }
  hub.post<{ Body: { name: string; password: string; code?: string } }>('/api/login', (req, reply) => {
    const person = str(req.body.name, 64)
    const password = str(req.body.password, 256)
    const { key, id } = s.transaction(() => {
      if (req.body.code && !s.one('SELECT 1 FROM users WHERE name=?', person))
        s.createUser(person, password)
      const key = s.login(person, password)
      const id = req.body.code ? acceptPerson(s, person, req.body.code).id : undefined
      return { key, id }
    })
    if (id) notify(person)
    reply.header('Set-Cookie', loginCookie(key, 7))
    return { ok: true, id }
  })
  hub.post('/api/logout', (req, reply) => {
    const owner = user(req)
    s.run('DELETE FROM local_links WHERE key=?', keyOf(req))
    s.run('DELETE FROM sessions WHERE key=?', keyOf(req))
    notify(owner)
    reply.header('Set-Cookie', 'collab=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0')
    return { ok: true }
  })
  hub.post<Body>('/api/chat-default', (req) => {
    const owner = user(req)
    return mutate(owner, () => room.chat.permissions.setDefault(owner, req.body.enabled))
  })
  hub.get('/api/projects', (req) => projectOverview(s, user(req)))
  hub.post<Body>('/api/projects/changes', (req) => {
    const who = user(req)
    const d = s.devices(who).find((x) => x.id === req.body.nodeId && x.enabled)
    const workspaceId = str(req.body.workspaceId)
    check(
      d && d.workspaces.some((w) => w.id === workspaceId && w.base && !w.missing),
      '请选择自己的 Git 工作区',
      403,
    )
    return bridge.ask(d.id, 'git.changes', { workspaceId })
  })
  hub.get('/api/home', (req) => {
    const owner = user(req)
    const general = generalRoom(s, owner)
    const tasks = s.visible(owner)
    const archives = s.archives(owner)
    const personal = new Map(
      s.db
        .prepare('SELECT task,title,pinned FROM thread_preferences WHERE person=?')
        .all(owner)
        .map((row) => [String(row.task), row]),
    )
    const devices = room.devices(owner)
    const teams = myTeams(s, owner, (id) => agents.has(id))
    for (const d of devices)
      for (const w of d.workspaces) {
        const last = s.one(
          `SELECT json_extract(command,'$.agent') AS kind FROM commands WHERE node=? AND json_extract(command,'$.workspaceId')=?
        AND json_extract(command,'$.role')='lead' AND json_extract(command,'$.agent')!='action' AND json_extract(run,'$.stage')='completed' ORDER BY rowid DESC LIMIT 1`,
          d.id,
          w.id,
        )
        const running = s.one(
          `SELECT task FROM commands WHERE node=? AND json_extract(command,'$.workspaceId')=?
        AND json_extract(command,'$.role')!='peer' AND json_extract(command,'$.type')='run.start'
        AND json_extract(run,'$.stage') IN ('accepted','received','pending') ORDER BY rowid LIMIT 1`,
          d.id,
          w.id,
        )
        if (running && s.canRead(owner, s.load(String(running.task))))
          w.activeTask = String(running.task)
        if (last) w.lastAgent = last.kind as typeof w.lastAgent
      }
    return {
      owner,
      ...contacts(s, owner),
      invitations: invitations(s, owner),
      defaultExecution: room.chat.permissions.defaultOn(owner),
      devices,
      teams,
      bots: bots(s, owner),
      skills: library(s, owner),
      sharedProjects: s.db
        .prepare("SELECT owner,project FROM shares WHERE person=? AND scope='' ORDER BY owner,project")
        .all(owner),
      generalId: general.id,
      local: local.local(keyOf(req), owner),
      tasks: tasks.map(
        ({
          id,
          goal,
          awaitingFirstMessage,
          createdAt,
          state,
          revision,
          project,
          discussion,
          review,
          skillReview,
          owner: taskOwner,
          teamId,
          members,
        }) => {
          const last = s.one(
            `SELECT json_extract(data,'$.time') AS time, substr(json_extract(data,'$.text'),1,120) AS preview
          FROM events WHERE task=? AND json_extract(data,'$.kind') IN ('message','edited','goal','completed','review','result','comment','revision') AND json_extract(data,'$.text')<>'' ORDER BY seq DESC LIMIT 1`,
            id,
          )
          const personalRow = personal.get(id)
          const alert = discussion
            ? undefined
            : s.one(
                `SELECT seq,json_extract(data,'$.kind') AS kind,json_extract(data,'$.time') AS time FROM events WHERE task=? AND json_extract(data,'$.kind') IN ('review','done','failed','unknown','waiting','limit') ORDER BY seq DESC LIMIT 1`,
                id,
              )
          return {
            notice: alert,
            title: personalRow?.title || undefined,
            pinnedAt: personalRow?.pinned || undefined,
            archivedAt: archives.get(id),
            isReview: !!review || !!skillReview,
            isSkillReview: !!skillReview || undefined,
            preview: skillReview
              ? reviewPhase(skillReview) + (skillReview.stale ? ' · 旧快照' : '')
              : (last?.preview ?? ''),
            awaitingFirstMessage,
            updated: skillReview?.updated ?? last?.time ?? createdAt ?? 0,
            mentionCount: s.one(
              'SELECT count(*) AS n FROM mentions WHERE task=? AND person=?',
              id,
              owner,
            )!.n,
            participants: [
              ...new Set(
                skillReview
                  ? [...skillReview.agents, skillReview.nodeName]
                  : members
                      .filter((m) => m.binding !== 'retired')
                      .flatMap((m) => [m.sponsor, m.bot?.name, m.agent].filter(Boolean)),
              ),
            ],
            teamId,
            discussion,
            owner: taskOwner,
            id,
            goal,
            state,
            revision,
            project: teamId ? s.projectName(teamId, project) : project,
          }
        },
      ),
    }
  })
  hub.post('/api/pairs', (req) => {
    const owner = user(req)
    const code = randomBytes(8).toString('hex')
    s.run('INSERT INTO pairs VALUES(?,?,?)', hash(code), owner, Date.now() + 300000)
    return { code }
  })
  hub.post<{ Body: { code: string; name: string } }>('/api/pair', (req) => {
    const key = hash(str(req.body.code, 64))
    const owner = s.one('SELECT owner FROM pairs WHERE key=? AND expires>?', key, Date.now())?.owner
    check(typeof owner === 'string', '配对码已失效', 403)
    const d: Device = {
      id: uid(),
      name: str(req.body.name, 80),
      enabled: true,
      version: 1,
      runtimes: [],
      workspaces: [],
      online: false,
    }
    const secret = token()
    return mutate(owner, () => {
      s.run('DELETE FROM pairs WHERE key=?', key)
      s.run('INSERT INTO devices VALUES(?,?,?,?)', d.id, owner, hash(secret), JSON.stringify(d))
      return { id: d.id, owner, secret, version: d.version }
    })
  })
  hub.post<{ Params: { id: string } }>('/api/devices/:id/quota', (req) => {
    const owner = user(req)
    const device = room
      .devices(owner)
      .find((d) => d.id === req.params.id && d.enabled && d.online && d.chatFiles)
    check(device, '只能查询自己已更新且在线的执行机额度', 403)
    return bridge.ask(device.id, 'usage.quota', {}, 45000)
  })
  hub.post<{ Params: { id: string } }>('/api/devices/:id/skills', (req) => {
    const owner = user(req)
    const device = room
      .devices(owner)
      .find((d) => d.id === req.params.id && d.enabled && d.online && d.chatPermissions)
    check(device, '只能刷新自己的在线新版助手', 403)
    return bridge.ask(device.id, 'skills.refresh', {})
  })
  hub.post<{ Params: { id: string } }>('/api/devices/:id/probe', (req) => {
    const owner = user(req)
    const peer = agents.get(req.params.id)
    check(
      peer?.owner === owner && s.devices(owner).find((d) => d.id === req.params.id && d.enabled),
      '设备未上线',
      409,
    )
    peer.ws.send(JSON.stringify({ type: 'probe' }))
    return { ok: true }
  })
  hub.post<{ Params: { id: string } }>('/api/devices/:id/revoke', (req) =>
    revoke(user(req), req.params.id),
  )
  hub.post('/api/local/unbind', (req) => {
    const d = auth(req)
    return revoke(ownerOf(d), d.id)
  })
  function revoke(owner: string, id: string) {
    const d = s.devices(owner).find((d) => d.id === id)
    check(d?.enabled, '找不到设备', 404)
    d.enabled = false
    d.version++
    s.transaction(() => {
      update(d)
      const shares = s.all<TeamShare>('SELECT data FROM team_shares WHERE node=?', d.id)
      for (const team of new Set(shares.map((x) => x.teamId)))
        dropShares(
          team,
          shares.filter((x) => x.teamId === team),
        )
      const jobs = s.all<Command>(
        `SELECT command AS data FROM commands WHERE node=? AND json_extract(run,'$.stage') NOT IN ('completed','failed','stopped')`,
        d.id,
      )
      for (const c of jobs)
        room.receipt(d, {
          id: uid(),
          commandId: c.commandId,
          stage: 'unknown',
          text: '授权已撤销，等待设备确认',
        })
    })
    agents.get(d.id)?.ws.send(JSON.stringify({ type: 'revoke', version: d.version }))
    notify(owner)
    return { ok: true }
  }
  type Body = { Body: Record<string, unknown> }
  hub.get('/api/evolution', (req) => lab.view(user(req)))
  hub.post<Body>('/api/evolution', (req) => {
    const owner = user(req)
    const result = s.transaction(() => lab.action(owner, req.body))
    lab.kick()
    notify(owner)
    return result ?? { ok: true }
  })
  hub.post<{ Body: SkillUpdate }>('/api/local/skill-reviews', (req) => {
    const d = auth(req),
      owner = ownerOf(d)
    return mutate(owner, () => receiveSkillReview(s, owner, d, req.body))
  })
  hub.post<{ Params: { id: string } } & Body>('/api/devices/:id/remote-review', (req) => {
    const owner = user(req)
    const d = s.devices(owner).find((x) => x.id === req.params.id && x.enabled && x.consult)
    check(d && typeof req.body.enabled === 'boolean', '请选择自己的新版设备', 403)
    d.remoteReview = req.body.enabled
    update(d)
    notify(owner)
    return { enabled: d.remoteReview }
  })
  hub.post<Body>('/api/local/skill-reviewers', (req) => {
    const source = auth(req)
    return reviewTargets(s, ownerOf(source), source, str(req.body.workspaceId), (id) => agents.has(id))
  })
  hub.post<{ Params: { id: string } } & Body>(
    '/api/local/skill-reviews/:id/consult',
    async (req, reply) => {
      const source = auth(req),
        owner = ownerOf(source),
        task = s.room(owner, req.params.id)
      const r = task.skillReview
      const { index, phase, attempt, diff } = req.body
      check(
        r &&
          r.nodeId === source.id &&
          r.version === source.version &&
          r.workspaceId &&
          task.owner === owner &&
          typeof index === 'number' &&
          Number.isInteger(index) &&
          index >= 0 &&
          index < r.agents.length &&
          r.attempt === attempt &&
          task.state === 'working' &&
          r.phase === phase,
        '联审请求已失效',
        409,
      )
      const { stage, round } = reviewProgress(r)
      check(
        (req.body.round ?? 1) === round &&
          (req.body.stage ?? (phase === 'cross' ? 'summary' : 'independent')) === stage &&
          (stage === 'summary'
            ? index === 0
            : stage === 'independent'
              ? !r.opinions[index]
              : !r.exchanges![round - 2][index]),
        '本轮评审请求已失效',
        409,
      )
      const ref = r.targets?.[index]
      check(ref, '未选择远程评审', 403)
      const allowed = () =>
        reviewTargets(s, owner, auth(req), r.workspaceId!, (id) => agents.has(id)).some(
          (x) => x.nodeId === ref.nodeId && x.agent === ref.agent && x.version === ref.version,
        )
      check(allowed(), '目标已离线或未授权', 403)
      check(
        typeof diff === 'string' &&
          Buffer.byteLength(diff) <= 96 * 1024 &&
          hash(r.base + diff) === r.digest,
        '联审快照不匹配',
        409,
      )
      check(
        s.run(
          'INSERT OR IGNORE INTO seen VALUES(?)',
          ['remote-review', task.id, attempt, stage, round, index].join(':'),
        ).changes,
        '本次请求已派发',
        409,
      )
      const content = skillReviewPrompt(
        task.goal,
        task.criteria,
        r.base,
        diff,
        phase === 'cross'
          ? r
          : {
              role:
                index === 0
                  ? '核对行为与边界条件'
                  : index === 1
                    ? '核对接口、状态与异常路径'
                    : '独立寻找反例，核对需求、测试覆盖与遗漏的回归路径',
            },
        index,
      )
      const control = new AbortController()
      reply.raw.once('close', () => control.abort())
      const result = await ask(owner)(ref, content, control.signal)
      check(allowed(), '跨机联审权限已变化', 403)
      return result
    },
  )
  hub.get('/api/local/core', (req) => {
    const owner = ownerOf(auth(req))
    const id = settings(s, owner).active
    return { id, files: bundle(s, owner, id) }
  })
  hub.get('/api/research', (req) => investigation.list(user(req)))
  hub.post<Body>('/api/research', (req) => investigation.action(user(req), req.body))
  hub.get('/api/plans', (req) => room.plans.list(user(req)))
  hub.post<Body>('/api/plans', (req) => {
    const owner = user(req)
    return mutate(owner, () => room.plans.action(owner, req.body))
  })
  hub.get('/api/learning', (req) => learningList(s, user(req)))
  hub.post<Body>('/api/learning', (req) => {
    const by = user(req)
    return mutate(by, () => decideLearning(s, by, req.body))
  })
  type Path = { Params: { id: string } }
  hub.post<Body>('/api/skills', (req) => {
    const owner = user(req)
    return mutate(owner, () => editSkill(s, owner, req.body))
  })
  hub.post<Body>('/api/identity', (req) => history(s, user(req), req.body))
  hub.post<Body>('/api/identity/notes', (req) => {
    const item = notes(s, user(req), req.body)
    return bridge.ask(item.nodeId, 'identity.notes', item)
  })
  hub.post<Body>('/api/bots', (req) => {
    const owner = user(req)
    return mutate(owner, () => saveBot(s, owner, room.devices(owner), req.body))
  })
  hub.post<Body>('/api/teams', (req) => {
    const person = user(req)
    return mutate(person, () => createTeam(s, person, req.body.name))
  })
  hub.post<Body>('/api/teams/invite', (req) =>
    s.transaction(() => inviteTeam(s, user(req), str(req.body.teamId, 64))),
  )
  hub.post<Body>('/api/teams/ticket', (req) => {
    const current = session(keyOf(req))
    const info = teamTicket(s, req.body.code)
    return { ...info, current, joined: current && s.inTeam(current, info.id) }
  })
  function rememberBrowser(req: FastifyRequest, person: string) {
    const current = session(keyOf(req))
    if (!current) return s.createSession(person, 90)
    check(current === person, '本浏览器已登录其他账号，请先退出', 409)
    s.run('UPDATE sessions SET expires=? WHERE key=?', Date.now() + 90 * 86400000, keyOf(req))
    return cookieOf(req)
  }
  hub.post<Body>('/api/teams/join', (req, reply) => {
    const current = session(keyOf(req))
    const name = current ?? str(req.body.name, 64)
    check(!current || !req.body.name || req.body.name === current, '登录账号已变化，请刷新', 409)
    const { team, key } = s.transaction(() => {
      const team = joinTeam(s, name, req.body.code)
      if (!current) {
        check(
          !s.one('SELECT 1 FROM users WHERE name=?', name),
          '昵称已被使用。请换一个昵称，已有账号请先登录。',
          409,
        )
        s.createUser(name)
      }
      return { team, key: rememberBrowser(req, name) }
    })
    reply.header('Set-Cookie', loginCookie(key, 90))
    notify(name)
    return { id: team.id, owner: name }
  })
  function passwordless(person: string) {
    return !!s.one('SELECT 1 FROM users WHERE name=? AND password IS NULL', person)
  }
  hub.post('/api/local/browser-login', (req) => {
    const d = auth(req)
    check(passwordless(ownerOf(d)), '仅限已绑定的昵称账号', 403)
    const code = token()
    s.run('DELETE FROM device_logins WHERE node=? OR expires<=?', d.id, Date.now())
    s.run('INSERT INTO device_logins VALUES(?,?,?,?)', hash(code), d.id, d.version, Date.now() + 120000)
    return { code }
  })
  hub.post<Body>('/api/device-login', (req, reply) => {
    const key = hash(str(req.body.code, 128))
    const sessionKey = s.transaction(() => {
      const row = s.one(
        `SELECT d.owner FROM device_logins l JOIN devices d ON l.node=d.id
       WHERE l.key=? AND l.expires>? AND l.version=json_extract(d.data,'$.version') AND json_extract(d.data,'$.enabled')=1`,
        key,
        Date.now(),
      )
      check(row && passwordless(String(row.owner)), '登录链接已失效，请重新从助手登录', 403)
      const person = String(row.owner)
      s.run('DELETE FROM device_logins WHERE key=?', key)
      return rememberBrowser(req, person)
    })
    reply.header('Set-Cookie', loginCookie(sessionKey, 90))
    return { ok: true }
  })
  function dropShares(id: string, shares: TeamShare[], departing?: string) {
    for (const x of shares) s.run('DELETE FROM team_shares WHERE team=? AND id=?', id, x.id)
    room.withdrawTeam(
      id,
      shares.map((x) => x.id),
      departing,
    )
  }
  function clearLocal(shares: TeamShare[]) {
    for (const node of new Set(shares.map((x) => x.nodeId))) {
      const ids = shares.filter((x) => x.nodeId === node).map((x) => x.id)
      agents.get(node)?.ws.send(JSON.stringify({ type: 'team.revoke', ids }))
    }
  }
  hub.post<Body>('/api/teams/share', async (req) => {
    const owner = user(req),
      id = str(req.body.teamId, 64)
    const prepare = () => {
      const d = room.devices(owner).find((d) => d.id === req.body.nodeId)
      check(d, '只能共享自己的设备', 403)
      return sharesFor(s, owner, id, req.body, d)
    }
    const offers = prepare()
    await bridge.ask(offers[0].nodeId, 'team.publish', { shares: offers })
    return mutate(owner, () => {
      check(user(req) === owner, '登录已失效', 401)
      const current = prepare()
      check(
        current[0].version === offers[0].version && current[0].localProject === offers[0].localProject,
        '设备或目录已变化',
        409,
      )
      for (const x of offers)
        s.run(
          'INSERT INTO team_shares VALUES(?,?,?,?,?,?,?,?,?)',
          x.id,
          id,
          owner,
          x.nodeId,
          x.workspaceId,
          x.agent,
          x.project,
          JSON.stringify(x),
          x.botId ?? '',
        )
      return { ids: offers.map((x) => x.id) }
    })
  })
  hub.post<Body>('/api/teams/unshare', (req) => {
    const owner = user(req),
      id = str(req.body.teamId, 64)
    const shares = s.all<TeamShare>(
      'SELECT data FROM team_shares WHERE team=? AND person=? AND id=?',
      id,
      owner,
      str(req.body.shareId),
    )
    check(shares.length === 1, '只能撤回自己的共享', 403)
    const result = mutate(owner, () => dropShares(id, shares))
    clearLocal(shares)
    return result
  })
  hub.post<Body>('/api/teams/remove', (req) => {
    const owner = user(req),
      id = str(req.body.teamId, 64),
      person = str(req.body.person, 64)
    const team = teamInfo(s, owner, id)
    check(
      (owner === person || owner === team.creator) && person !== team.creator && s.inTeam(person, id),
      '无权移除此成员',
      403,
    )
    const shares = s.all<TeamShare>('SELECT data FROM team_shares WHERE team=? AND person=?', id, person)
    const pending = invitations(s, team.creator).filter((x) => x.scope === 'team' && x.target === id)
    const result = mutate(team.creator, () => {
      s.run('DELETE FROM team_members WHERE team=? AND person=?', id, person)
      s.run('DELETE FROM team_tickets WHERE team=?', id)
      dropShares(id, shares, person)
    })
    clearLocal(shares)
    refresh(new Set(pending.map((x) => x.person)))
    notify(person)
    return result
  })
  hub.post<Body>('/api/device-pairings', (req) => local.pairing(req.body))
  hub.get<{ Params: { code: string } }>('/api/device-pairings/:code', (req) => {
    user(req)
    return local.pending(req.params.code)
  })
  hub.post<Body>('/api/device-approve', (req) => {
    const owner = user(req)
    return mutate(owner, () => local.approve(owner, str(req.body.code)))
  })
  hub.post<Body>('/api/device-poll', (req) => local.poll(str(req.body.id), str(req.body.proof)))
  hub.post<Body>('/api/local-links', (req) => local.request(user(req), req.body, keyOf(req)))
  hub.post<Body>('/api/local/claim', (req) => local.claim(ownerOf(auth(req)), str(req.body.id)))
  hub.post<Body>('/api/local/open', (req) => {
    const d = auth(req)
    return local.request(ownerOf(d), req.body, '', d)
  })
  hub.post<Body>('/api/local/consume', (req) => local.consume(user(req), keyOf(req), str(req.body.id)))
  hub.post<Body>('/api/local/register', (req) => {
    const d = auth(req),
      owner = ownerOf(d)
    return mutate(owner, () => {
      const w = local.workspace(d, owner, req.body)
      update(d)
      return w
    })
  })
  hub.post<Body>('/api/review-source', (req) => {
    const owner = user(req)
    const d = s.devices(owner).find((d) => d.enabled && d.id === req.body.nodeId)
    check(
      d?.reviewCapable && d.workspaces.some((w) => !w.missing && w.id === req.body.workspaceId),
      '只能从自己的已登记目录选取代码',
      403,
    )
    return bridge.ask(d.id, 'review.source', {
      workspaceId: req.body.workspaceId,
      path: req.body.path ? str(req.body.path, 300) : undefined,
      query: req.body.query ? str(req.body.query, 150) : undefined,
    })
  })
  hub.post<Body>('/api/local/trees', async (req) => {
    const owner = user(req)
    const d = s.devices(owner).find((d) => d.id === req.body.nodeId && d.enabled)
    check(d, '设备不可用', 403)
    return bridge.ask(d.id, req.body.remove ? 'tree.remove' : 'tree.list', { id: req.body.remove })
  })
  hub.get<{ Querystring: { project: string; owner?: string } }>('/api/knowledge', (req) => {
    const person = user(req)
    const owner = req.query.owner ? str(req.query.owner, 64) : person
    const project = s.projectName(owner, str(req.query.project, 128))
    check(s.canProject(person, owner, project), '未共享项目记忆', 403)
    return knowledge(s, owner, project).filter((n) => person === owner || !n.nodeId)
  })
  hub.post<Body>('/api/knowledge', (req) => {
    const person = user(req)
    const owner = req.body.owner ? str(req.body.owner, 64) : person
    const project = s.projectName(owner, str(req.body.project, 128))
    check(
      s.canProject(person, owner, project) && (owner === person || req.body.scope === 'project'),
      '无权操作此范围的记忆',
      403,
    )
    return mutate(owner, () => editKnowledge(s, owner, project, req.body, undefined, undefined, person))
  })
  hub.post<Body>('/api/invitations', (req) => {
    const owner = user(req)
    const invitation = s.transaction(() => sendInvitation(s, owner, req.body))
    refresh(new Set([owner, invitation.person]))
    return invitation
  })
  hub.post<Path & Body>('/api/invitations/:id', (req) => {
    const viewer = user(req)
    const invitation = s.transaction(() => respondInvitation(s, viewer, req.params.id, req.body.action))
    if (req.body.action === 'accept') notify(invitation.person)
    else refresh(new Set([invitation.owner, invitation.person]))
    return invitation
  })
  hub.post<Body>('/api/accept-invite', (req) => {
    const person = user(req)
    return mutate(person, () => acceptPerson(s, person, req.body.code))
  })
  hub.post<Path & Body>('/api/tasks/:id/people', (req) => {
    const person = user(req)
    const t = s.room(person, req.params.id)
    check(!t.teamId && person === t.owner && !t.general, '只有房主可以管理邀请', 403)
    const guest = str(req.body.person, 64)
    if (req.body.action === 'remove') {
      const result = mutate(person, () => revokePerson(s, t, guest, str(req.body.scope), room.withdraw))
      notify(guest)
      return result
    }
    const before = invitations(s, person).some(
      (x) =>
        x.owner === person &&
        x.person === guest &&
        x.scope === req.body.scope &&
        (x.scope === 'project' ? x.label === t.project : x.target === t.id),
    )
    const result = mutate(person, () => invitePerson(s, t, req.body))
    if (before) refresh(new Set([guest]))
    return result
  })
  hub.post<Body>('/api/tasks', async (req) => {
    const owner = user(req)
    const key = req.body.draftId ? str(req.body.draftId, 128) : undefined
    const prior = () =>
      key ? s.one('SELECT task FROM drafts WHERE owner=? AND key=?', owner, key)?.task : undefined
    const existing = prior()
    if (existing) return { id: existing }
    const snapshot = await projectSnapshot(s, bridge.ask, owner, req.body)
    return mutate(owner, () => {
      const previous = prior()
      if (previous) return { id: previous }
      const result = room.create(owner, req.body, undefined, snapshot)
      if (key) s.run('INSERT INTO drafts VALUES(?,?,?)', owner, key, result.id)
      return result
    })
  })
  hub.get<Path & { Querystring: { after?: string } }>('/api/tasks/:id', (req) => {
    const person = user(req)
    const task = s.room(person, req.params.id)
    const projectAccess = s.canProject(person, task.teamId ?? task.owner, task.project)
    return {
      task,
      participants: task.skillReview ? [person] : participants(s, task),
      unreadMentions: s.db
        .prepare('SELECT seq FROM mentions WHERE task=? AND person=? ORDER BY seq')
        .all(task.id, person)
        .map((r) => r.seq),
      moderatorOnline: task.moderator ? !!room.chat.host(task) : undefined,
      ...folders.list(task),
      people: task.teamId || task.skillReview ? [] : people(s, task),
      projectAccess,
      runs: s.runs(task.id),
      events: s.events(task.id, Number(req.query.after ?? 0)),
      knowledge:
        task.general || !projectAccess
          ? undefined
          : knowledge(s, task.teamId ?? task.owner, task.project).filter(
              (n) => (!task.teamId && person === task.owner) || !n.nodeId,
            ),
      memories: task.general ? memories(s, task.owner) : undefined,
    }
  })
  hub.post<Path & Body>('/api/tasks/:id/preferences', (req) => {
    const person = user(req)
    const t = s.room(person, req.params.id)
    check(!t.general, '常驻总聊已固定', 409)
    const { title, pinned } = req.body
    check((title !== undefined) !== (pinned !== undefined), '请一次变更一项会话设置')
    if (title !== undefined) {
      const name = title === '' ? null : str(title, 80)
      s.run(
        'INSERT INTO thread_preferences(person,task,title) VALUES(?,?,?) ON CONFLICT(person,task) DO UPDATE SET title=excluded.title',
        person,
        t.id,
        name,
      )
    } else {
      check(typeof pinned === 'boolean', '请选择置顶或取消置顶')
      s.run(
        'INSERT INTO thread_preferences(person,task,pinned) VALUES(?,?,?) ON CONFLICT(person,task) DO UPDATE SET pinned=excluded.pinned',
        person,
        t.id,
        pinned ? Date.now() : null,
      )
    }
    refresh(new Set([person]))
    return { ok: true }
  })
  hub.post<Path & Body>('/api/tasks/:id/archive', (req) => {
    const person = user(req)
    const task = s.room(person, req.params.id)
    check(!task.general, '常驻总聊不能归档', 409)
    const archived = req.body?.archived
    check(typeof archived === 'boolean', '请选择归档或恢复')
    const result = archived
      ? s.run('INSERT OR IGNORE INTO archives VALUES(?,?,?)', person, task.id, Date.now())
      : s.run('DELETE FROM archives WHERE person=? AND task=?', person, task.id)
    if (result.changes) refresh(new Set([person]))
    return {
      archivedAt: archived
        ? s.one('SELECT archived FROM archives WHERE person=? AND task=?', person, task.id)!.archived
        : null,
    }
  })
  hub.post<Path & Body>('/api/tasks/:id/read-mentions', (req) => {
    const person = user(req),
      task = s.room(person, req.params.id)
    const seq = Number(req.body.through)
    check(Number.isSafeInteger(seq) && seq > 0 && seq <= task.seq, '无效消息序号')
    const result = s.run(
      'DELETE FROM mentions WHERE task=? AND person=? AND seq<=?',
      task.id,
      person,
      seq,
    )
    if (result.changes) notify(person)
    return { ok: true }
  })
  hub.post<Path & Body>('/api/tasks/:id/invite', (req) => {
    const owner = user(req)
    const t = s.room(owner, req.params.id)
    check(t.teamId || t.owner === owner, '只有房主可邀请已有会话', 403)
    return mutate(t.owner, () => invite(s, t, req.body, owner))
  })
  hub.post<Body>('/api/join', (req) => {
    const d = auth(req)
    const owner = ownerOf(d)
    return mutate(owner, () => attach(s, d, owner, req.body))
  })
  hub.post<Path & Body>('/api/tasks/:id/actions', async (req) => {
    const owner = user(req)
    const t = s.room(owner, req.params.id)
    check(!t.skillReview, '请从原客户端操作 Skill 联审', 409)
    if (req.body.action === 'review_patch' && t.review?.project) {
      const prepare = await patchOriginals(s, bridge.ask, t, owner, req.body)
      return mutate(t.owner, () => {
        const current = s.room(owner, t.id)
        prepare(current)
        return room.user(current, req.body, owner)
      })
    }
    if (req.body.action === 'bring' && req.body.allowDelegate === true) {
      const grant = room.grant(t, req.body, owner)
      await bridge.ask(grant.nodeId, 'grant.issue', grant)
      return mutate(t.owner, () => room.user(s.room(owner, t.id), req.body, owner, grant))
    }
    return mutate(t.owner, () => room.user(t, req.body, owner))
  })
  hub.post<Path & { Body: { name: string; args: Record<string, unknown> } }>(
    '/api/commands/:id/tool',
    (req) => {
      const d = auth(req)
      const { t, m, cmd } = room.context(d, req.params.id)
      const { name, args } = req.body
      if (cmd.observe)
        check(
          [
            'get_task',
            'get_context',
            'list_members',
            'read_inbox',
            'read_project_memory',
            'list_files',
            'read_file',
          ].includes(name),
          '本次仅讨论',
          403,
        )
      if (t.review && name === 'review_inspect')
        return inspectReview(
          s,
          bridge.ask,
          () => room.context(auth(req), req.params.id),
          args.request,
        ).then((result) => {
          if (result.windows.length) notify(t.owner)
          return result
        })
      if (t.review) return room.tool(d, req.params.id, name, args)
      if (t.teamId && m.role === 'peer')
        check(!['propose_patch', 'publish_shared'].includes(name), '讨论成员只能查看共享资料', 403)
      if (['list_files', 'read_file', 'propose_patch', 'publish_shared'].includes(name)) {
        const op = (
          {
            list_files: 'list',
            read_file: 'read',
            propose_patch: 'propose',
            publish_shared: 'publish',
          } as Record<string, string>
        )[name]
        return folder(t, ownerOf(d), { ...args, op })
      }
      if (
        [
          'get_context',
          'check_execution',
          'get_overview',
          'list_plans',
          'list_members',
          'list_agents',
          'list_actions',
          'read_inbox',
          'get_task',
          'inspect_task',
          'recall',
          'read_project_memory',
        ].includes(name)
      )
        return room.tool(d, req.params.id, name, args)
      return mutate(t.owner, () => room.tool(d, req.params.id, name, args))
    },
  )
  const folders = directories(s, bridge.ask, notify, (id) => agents.has(id))
  hub.post<Body>('/api/local/unshare', (req) => {
    const d = auth(req)
    const person = ownerOf(d)
    const t = s.room(person, str(req.body.taskId))
    const id = str(req.body.shareId)
    check(folders.active(t, id).d.id === d.id, '来源设备不匹配', 403)
    return folder(t, person, { op: 'revoke', shareId: id })
  })
  function folder(t: Task, person: string, a: Record<string, unknown>) {
    return folders.handle(t, person, a, (d, share, args) =>
      fileRequest(d, t, person, 'folder.publish', args, { share: share.id }),
    )
  }
  hub.post<Path & Body>('/api/tasks/:id/folders', (req) => {
    const d = auth(req),
      who = ownerOf(d)
    const t = s.room(who, req.params.id)
    return mutate(t.owner, () => folders.add(t, d, who, req.body))
  })
  hub.post<Path & Body>('/api/tasks/:id/folder', (req) => {
    const who = user(req)
    return folder(s.room(who, req.params.id), who, req.body)
  })
  const uploader = uploads(s, root)
  hub.post<{ Body: FileInfo }>('/api/message-files', (req) => {
    const who = user(req)
    return uploader.start(draftScope(who), { ...req.body, kind: 'file', base: '' })
  })
  hub.put<Path & { Body: Buffer; Querystring: { offset: string } }>(
    '/api/message-files/:id',
    { bodyLimit: 1024 * 1024 },
    (req) => uploader.chunk(draftScope(user(req)), req.params.id, Number(req.query.offset), req.body),
  )
  hub.post<Path>('/api/message-files/:id/finish', (req) => {
    const who = user(req)
    const file = uploader.finish(draftScope(who), req.params.id, (info) => ({
      ...info,
      id: req.params.id,
      memberId: who,
      runId: '',
      inputs: [],
      revision: 0,
    }))
    return { id: file.id, sha256: file.sha256 }
  })
  const permits = new Map<
    string,
    { node: string; room: string; owner: string; file?: string; share?: string }
  >()
  async function fileRequest(
    d: Device,
    t: Task,
    owner: string,
    op: string,
    args: object,
    access: { file?: string; share?: string },
  ) {
    const key = token()
    permits.set(key, { node: d.id, room: t.id, owner, ...access })
    try {
      return await bridge.ask(d.id, op, { ...args, taskId: t.id, key }, 600000)
    } finally {
      permits.delete(key)
    }
  }
  function accessFile(req: FastifyRequest, id: string, file?: string) {
    if (req.headers.authorization) {
      const d = auth(req)
      if (req.headers['x-transfer']) {
        const permit = permits.get(str(req.headers['x-transfer']))
        check(
          permit && permit.node === d.id && permit.room === id && permit.file === file,
          '传输许可无效',
          403,
        )
        const t = s.room(permit.owner, id)
        if (permit.share) folders.active(t, permit.share)
        return {
          t,
          source: permit.share ? 'share:' + permit.share : 'patch:' + permit.owner + ':' + d.id,
          cmd: { memberId: permit.owner, runId: permit.share ?? '', inputs: [] },
        }
      }
      const { cmd, t } = room.context(d, str(req.headers['x-command']))
      check(t.id === id, '房间不匹配', 403)
      if (cmd.observe)
        check(file && cmd.attachments?.some((a) => a.id === file), '本次仅可接收选定附件', 403)
      return { t, source: 'run:' + cmd.runId, cmd }
    }
    const who = user(req)
    return { t: s.room(who, id), source: 'user:' + who, cmd: { memberId: who, runId: '', inputs: [] } }
  }
  hub.post<Path & { Body: FileInfo }>('/api/tasks/:id/uploads', (req) => {
    const { t, source } = accessFile(req, req.params.id)
    return uploader.start(uploadScope(t, source), req.body)
  })
  type Transfer = { Params: { id: string; upload: string } }
  hub.put<Transfer & { Body: Buffer; Querystring: { offset: string } }>(
    '/api/tasks/:id/uploads/:upload',
    { bodyLimit: 1024 * 1024 },
    (req) => {
      const { t, source } = accessFile(req, req.params.id)
      return uploader.chunk(
        uploadScope(t, source),
        req.params.upload,
        Number(req.query.offset),
        req.body,
      )
    },
  )
  hub.post<Transfer>('/api/tasks/:id/uploads/:upload/finish', (req) => {
    const { t, source, cmd } = accessFile(req, req.params.id)
    return mutate(t.owner, () =>
      uploader.finish(uploadScope(t, source), req.params.upload, (info) => room.publish(t, cmd, info)),
    )
  })
  hub.get<{ Params: { id: string; file: string }; Querystring: { preview?: string } }>(
    '/api/tasks/:id/files/:file',
    (req, reply) => {
      const { id, file } = req.params
      const { t } = accessFile(req, id, file)
      const [f] = room.files(t, [file])
      const path = join(root, 'files', f.sha256)
      const preview = req.query.preview === '1' && f.mimeType
      reply
        .type(preview || 'application/octet-stream')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'private, no-store')
        .header('Accept-Ranges', 'bytes')
        .header('ETag', '"' + f.sha256 + '"')
      reply.header(
        'Content-Disposition',
        (preview ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(f.name),
      )
      if (req.headers.range) {
        const { start, end } = range(req.headers.range, f.size)
        reply
          .code(206)
          .header('Content-Range', 'bytes ' + start + '-' + end + '/' + f.size)
          .header('Content-Length', end - start + 1)
        return reply.send(createReadStream(path, { start, end }))
      }
      return reply.header('Content-Length', f.size).send(createReadStream(path))
    },
  )
  hub.post<Path & Body>('/api/tasks/:id/changes', async (req) => {
    const who = user(req)
    const t = s.room(who, req.params.id)
    check(
      !t.general && !t.skillReview && ['working', 'review', 'waiting'].includes(t.state),
      '房间不接受修改',
      409,
    )
    const d = s.devices(who).find((d) => d.id === req.body.nodeId && d.enabled)
    const workspaceId = str(req.body.workspaceId)
    check(d && d.workspaces.some((w) => w.id === workspaceId && w.base), '请选择自己的 Git 工作区', 403)
    if (!req.body.paths) return bridge.ask(d.id, 'git.changes', { workspaceId })
    return fileRequest(
      d,
      t,
      who,
      'git.publish',
      { workspaceId, base: str(req.body.base), paths: strings(req.body.paths) },
      {},
    )
  })
  hub.post<Path & Body>('/api/tasks/:id/save', async (req) => {
    const who = user(req)
    const task = s.room(who, req.params.id)
    const [file] = room.files(task, [str(req.body.file)])
    const d = s.devices(who).find((d) => d.enabled && d.id === req.body.nodeId)
    check(d, '只能保存到自己的设备', 403)
    return fileRequest(d, task, who, 'file.save', { file }, { file: file.id })
  })
  hub.get('/ws/web', { websocket: true }, (ws, req) => {
    const key = keyOf(req)
    const owner = session(key)
    if (!owner) return ws.close(4001)
    browsers.set(ws, { owner, key })
    ws.on('close', () => browsers.delete(ws))
    ws.send('refresh')
  })
  hub.get('/ws/node', { websocket: true }, (ws) => {
    let d: Device
    let owner: string
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString())
        if (!d) {
          check(msg.type === 'hello', '请先认证')
          d = registered(str(msg.secret))
          owner = ownerOf(d)
          if (!d.enabled) {
            agents.set(d.id, { ws, sent: new Set(), owner })
            ws.send(JSON.stringify({ type: 'revoke', version: d.version }))
            return
          }
          check(msg.version === d.version, '策略版本不匹配')
          d.teamSharing = Array.isArray(msg.teamShares)
          d.multiAgent = msg.multiAgent === true
          d.identities = msg.identities === true
          d.groupRouting = msg.groupRouting === true
          d.consult = msg.consult === true
          d.reviewCapable = msg.reviewCapable === true
          d.projectReview = msg.projectReview === true
          d.chatPermissions = msg.chatPermissions === true
          d.chatFiles = msg.chatFiles === true
          delete d.nativeSkills
          delete d.nativeError
          d.workspaces = msg.workspaces.map(metadata)
          d.paused = !!msg.paused
          runtimes(d, msg)
          d.actions = (msg.actions ?? []).map((a: any) => ({
            id: str(a.id, 80),
            version: str(a.version, 64),
            workspaceId: str(a.workspaceId),
          }))
          update(d)
          const prior = s.all<TeamShare>('SELECT data FROM team_shares WHERE node=?', d.id)
          const missing = prior.filter((x) => !d.teamSharing || !msg.teamShares.includes(x.id))
          if (missing.length)
            s.transaction(() => {
              for (const team of new Set(missing.map((x) => x.teamId)))
                dropShares(
                  team,
                  missing.filter((x) => x.teamId === team),
                )
            })
          agents.get(d.id)?.ws.close(4002)
          agents.set(d.id, { ws, sent: new Set(), owner })
          s.transaction(() => room.chat.permissions.syncDefaults(owner, d.id))
          const stale = msg.queued.filter((id: string) => {
            const { cmd, job } = s.command(id, d.id)
            const t = s.load(cmd.taskId)
            const m = t.members.find((m) => m.id === cmd.memberId)
            return (
              !s.canRead(owner, t) ||
              cmd.policyVersion !== d.version ||
              cmd.revision !== t.revision ||
              !m ||
              m.binding === 'retired' ||
              !approvedTurn(t, m, cmd) ||
              (cmd.execution &&
                (!d.chatPermissions ||
                  d.paused ||
                  (t.teamId && teamPermission(s, t, m, d)?.mode !== 'work'))) ||
              (t.teamId && (d.paused || !teamPermission(s, t, m, d))) ||
              ['done', 'cancelled', 'stopping'].includes(t.state) ||
              job.stage === 'unknown'
            )
          })
          const folders = s.db
            .prepare("SELECT id FROM directories WHERE json_extract(data,'$.nodeId')=?")
            .all(d.id)
            .map((r) => r.id)
          const teamShares = s.db
            .prepare('SELECT id FROM team_shares WHERE node=?')
            .all(d.id)
            .map((x) => x.id)
          ws.send(
            JSON.stringify({
              type: 'ready',
              stale,
              folders,
              teamShares,
              passwordless: passwordless(owner),
            }),
          )
          s.transaction(() => room.plans.advance())
          dispatch()
          notify(owner)
          return
        }
        check(agents.get(d.id)?.ws === ws, '设备连接已替换')
        if (msg.type === 'ping') return ws.send(JSON.stringify({ type: 'pong' }))
        const current = s.devices(owner).find((x) => x.id === d.id)!
        if (msg.type === 'revoked' && !current.enabled) {
          const jobs = s.all<Command>(
            `SELECT command AS data FROM commands WHERE node=? AND json_extract(run,'$.stage') IN ('unknown','queued')`,
            d.id,
          )
          mutate(owner, () => {
            current.revokedAt = Date.now()
            update(current)
            for (const c of jobs)
              room.receipt(current, {
                id: uid(),
                commandId: c.commandId,
                stage: 'stopped',
                text: '设备已撤销授权并停止',
              })
          })
          return ws.close(4003)
        }
        if (!current.enabled) return
        if (msg.type === 'reply') return bridge.reply(ws, msg)
        if (msg.type === 'local.confirm') {
          let error = ''
          try {
            const key = local.confirm(owner, current, str(msg.id), msg.workspaceId)
            for (const [browser, b] of browsers)
              if (b.key === key)
                browser.send(JSON.stringify({ type: 'local', workspaceId: msg.workspaceId }))
          } catch (e) {
            error = (e as Error).message
          }
          ws.send(JSON.stringify({ type: 'local.confirmed', id: msg.id, error }))
        }
        if (msg.type === 'pause') {
          current.paused = !!msg.paused
          mutate(owner, () => update(current))
        }
        if (msg.type === 'native.skills' && current.chatPermissions) {
          current.nativeSkills = catalogFor(current, msg.items)
          current.nativeError = msg.error ? str(msg.error, 180) : undefined
          mutate(owner, () => update(current))
          return
        }
        if (msg.type === 'runtimes') {
          runtimes(current, msg)
          mutate(owner, () => update(current))
        }
        if (msg.type === 'receipt') {
          const r: Receipt = msg.receipt
          const { cmd } = s.command(r.commandId, d.id)
          mutate(s.load(cmd.taskId).owner, () => room.receipt(d, r))
          agents.get(d.id)?.sent.delete(r.commandId)
          ws.send(JSON.stringify({ type: 'ack', id: r.id }))
        }
      } catch (e) {
        ws.close((e as any).statusCode === 403 ? 4003 : 4000, 'Invalid device message')
      }
    })
    ws.on('close', () => {
      bridge.offline(ws)
      if (d && agents.get(d.id)?.ws === ws) {
        agents.delete(d.id)
        notify(owner)
      }
    })
  })
  hub.addHook('onClose', async () => {
    closing = true
    for (const control of verifying.values()) control.abort()
    lab.close()
    investigation.close()
    agents.clear()
    browsers.clear()
    s.db.close()
  })
  return hub
}
