import { randomBytes, randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import type { Device, Workspace } from '../../../packages/protocol/index.ts'
import { agents } from '../../../packages/protocol/index.ts'
import { hash, token, check, str, type Store } from './store.ts'

type Args = Record<string, unknown>
export function localServices(s: Store) {
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS local_links(key TEXT PRIMARY KEY,node TEXT,workspace TEXT);
    CREATE TABLE IF NOT EXISTS link_requests(id TEXT PRIMARY KEY,kind TEXT,owner TEXT,session TEXT,node TEXT,workspace TEXT,task TEXT,expires INTEGER);
    CREATE TABLE IF NOT EXISTS device_authorizations(id TEXT PRIMARY KEY,proof TEXT,code TEXT UNIQUE,details TEXT,result TEXT,expires INTEGER);
    CREATE TABLE IF NOT EXISTS drafts(owner TEXT,key TEXT,task TEXT,PRIMARY KEY(owner,key));
  `)
  function local(key: string, owner: string) {
    const link = s.one('SELECT node,workspace FROM local_links WHERE key=?', key)
    const d = s.devices(owner).find((d) => d.enabled && d.id === link?.node)
    if (!d) return
    const w = d.workspaces.find((w) => w.id === link?.workspace)
    return { nodeId: d.id, workspaceId: w?.id }
  }
  function link(key: string, node: string, workspace?: string) {
    s.run('INSERT OR REPLACE INTO local_links VALUES(?,?,?)', key, node, workspace ?? null)
  }
  function request(owner: string, a: Args, key = '', device?: Device) {
    s.run('DELETE FROM link_requests WHERE expires<=?', Date.now())
    const id = token()
    const kind = device ? 'open' : str(a.kind)
    check(device || ['identify', 'choose', 'share'].includes(kind), '未知本机操作')
    const task = a.taskId ? str(a.taskId) : ''
    if (task) s.room(owner, task)
    if (kind === 'share') check(task, '请指定房间')
    const workspace = a.workspaceId ? str(a.workspaceId) : ''
    if (workspace)
      check(
        device?.workspaces.some((w) => w.id === workspace),
        '工作区未登记',
        403,
      )
    s.run(
      'INSERT INTO link_requests VALUES(?,?,?,?,?,?,?,?)',
      hash(id),
      kind,
      owner,
      key,
      device?.id ?? '',
      workspace,
      task,
      Date.now() + 120000,
    )
    return { id }
  }
  function claim(owner: string, id: string) {
    const r = s.one(
      `SELECT * FROM link_requests WHERE id=? AND owner=? AND expires>? AND kind!='open'`,
      hash(id),
      owner,
      Date.now(),
    )
    check(
      r &&
        s.one(
          'SELECT 1 FROM sessions WHERE key=? AND owner=? AND expires>?',
          String(r.session),
          owner,
          Date.now(),
        ),
      '请求已过期或账号不匹配',
      403,
    )
    const t = r.task ? s.room(owner, String(r.task)) : undefined
    return { kind: String(r.kind), taskId: t?.id, goal: t?.goal }
  }
  function confirm(owner: string, d: Device, id: string, workspace?: string) {
    const req = claim(owner, id)
    const r = s.one('SELECT session FROM link_requests WHERE id=?', hash(id))!
    if (req.kind === 'choose')
      check(
        d.workspaces.some((w) => w.id === workspace),
        '工作区未登记',
      )
    link(String(r.session), d.id, workspace)
    s.run('DELETE FROM link_requests WHERE id=?', hash(id))
    return String(r.session)
  }
  function consume(owner: string, key: string, id: string) {
    const r = s.one(
      "SELECT * FROM link_requests WHERE id=? AND owner=? AND kind='open' AND expires>?",
      hash(id),
      owner,
      Date.now(),
    )
    check(
      r && s.devices(owner).some((d) => d.enabled && d.id === r.node),
      '打开凭据无效、已使用或登录账号不匹配',
      403,
    )
    if (r.task) s.room(owner, String(r.task))
    link(key, String(r.node), String(r.workspace))
    s.run('DELETE FROM link_requests WHERE id=?', hash(id))
    return { taskId: String(r.task), workspaceId: String(r.workspace), nodeId: String(r.node) }
  }
  function workspace(device: Device, owner: string, a: Args) {
    const w = metadata(a)
    const old = device.workspaces.find((x) => x.id === w.id)
    if (old) check(old.project === w.project, '工作区项目不一致', 409)
    if (!old && !a.explicit) {
      const projects = new Set(s.devices(owner).flatMap((d) => d.workspaces.map((x) => x.project)))
      const name = w.project
      for (let i = 2; projects.has(w.project); i++) w.project = name + ' (' + i + ')'
    }
    device.workspaces = [w, ...device.workspaces.filter((x) => x.id !== w.id)]
    return w
  }
  function pairing(a: Args) {
    const id = token()
    const code = randomBytes(5).toString('hex').toUpperCase()
    const details = {
      name: str(a.name, 80),
      account: str(a.account, 80),
      agents: agents.filter((k) => Array.isArray(a.agents) && a.agents.includes(k)),
    }
    s.run('DELETE FROM device_authorizations WHERE expires<=?', Date.now())
    s.run(
      'INSERT INTO device_authorizations VALUES(?,?,?,?,NULL,?)',
      hash(id),
      hash(str(a.proof)),
      code,
      JSON.stringify(details),
      Date.now() + 300000,
    )
    return { id, code, hub: hostname() }
  }
  function pending(code: string) {
    const row = s.one(
      'SELECT * FROM device_authorizations WHERE code=? AND result IS NULL AND expires>?',
      code.toUpperCase(),
      Date.now(),
    )
    check(row, '无效的设备核对码', 404)
    return JSON.parse(String(row.details))
  }
  function approve(owner: string, code: string) {
    const { name } = pending(code)
    const d: Device = {
      name,
      id: randomUUID(),
      enabled: true,
      version: 1,
      workspaces: [],
      runtimes: [],
      online: false,
    }
    const proof = s.one(
      'SELECT proof FROM device_authorizations WHERE code=?',
      code.toUpperCase(),
    )!.proof
    s.run('INSERT INTO devices VALUES(?,?,?,?)', d.id, owner, proof, JSON.stringify(d))
    s.run(
      'UPDATE device_authorizations SET result=? WHERE code=?',
      JSON.stringify({ id: d.id, owner, version: 1 }),
      code.toUpperCase(),
    )
    return { id: d.id }
  }
  function poll(id: string, proof: string) {
    const r = s.one(
      'SELECT result FROM device_authorizations WHERE id=? AND proof=? AND expires>?',
      hash(id),
      hash(proof),
      Date.now(),
    )
    check(r, '配对已过期', 403)
    if (!r.result) return { pending: true }
    s.run('DELETE FROM device_authorizations WHERE id=?', hash(id))
    return JSON.parse(String(r.result))
  }
  return { local, request, claim, confirm, consume, workspace, pairing, pending, approve, poll }
}
export function metadata(w: Args): Workspace {
  return {
    id: str(w.id),
    project: str(w.project, 128),
    alias: str(w.alias, 128),
    base: String(w.base ?? ''),
    dirty: !!w.dirty,
    missing: !!w.missing,
  }
}
