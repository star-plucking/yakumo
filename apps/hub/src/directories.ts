import { randomUUID } from 'node:crypto'
import type { Share, Task, Device, Proposal } from '../../../packages/protocol/index.ts'
import { check, str, type Store } from './store.ts'

type Request = Record<string, unknown>
export function directories(
  s: Store,
  ask: (node: string, op: string, args: object) => Promise<any>,
  notify: (owner: string) => void,
  online: (nodeId: string) => boolean,
) {
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS proposals(id TEXT PRIMARY KEY,task TEXT,data TEXT);`)
  function active(t: Task, id: string) {
    const share = s.all<Share>('SELECT data FROM directories WHERE id=? AND task=?', id, t.id)[0]
    check(
      share && s.canRead(share.owner, t) && ['working', 'waiting', 'review'].includes(t.state),
      '共享已撤回或房间已结束',
      403,
    )
    const d = s
      .devices(share.owner)
      .find((d) => d.enabled && d.id === share.nodeId && d.version === share.version)
    check(d, '来源设备已撤销', 403)
    return { d, share }
  }
  function list(t: Task) {
    const folders = s
      .all<Share>('SELECT data FROM directories WHERE task=?', t.id)
      .filter((x) =>
        s.devices(x.owner).some((d) => d.enabled && d.version === x.version && d.id === x.nodeId),
      )
    const proposals = s.all<Proposal>('SELECT data FROM proposals WHERE task=?', t.id)
    return { folders: folders.map((f) => ({ ...f, online: online(f.nodeId) })), proposals }
  }
  function add(t: Task, d: Device, owner: string, a: Request) {
    check(
      !t.general && !t.skillReview && ['working', 'waiting', 'review'].includes(t.state),
      '当前房间不接受共享',
      409,
    )
    const share: Share = {
      id: str(a.id, 64),
      nodeId: d.id,
      owner,
      alias: str(a.alias, 128),
      version: d.version,
      taskId: t.id,
    }
    s.run('INSERT INTO directories VALUES(?,?,?,?)', share.id, t.id, owner, JSON.stringify(share))
    s.event(t, 'share', owner, '共享目录 · ' + share.alias)
    return share
  }
  async function handle(
    t: Task,
    person: string,
    a: Request,
    publish: (d: Device, share: Share, args: object) => Promise<any>,
  ) {
    const op = str(a.op)
    if (op === 'list' && !a.shareId) return list(t).folders
    const { share, d } = active(t, str(a.shareId))
    const args = {
      taskId: t.id,
      shareId: share.id,
      path: String(a.path ?? ''),
      sha256: a.sha256,
      offset: a.offset,
      query: a.query,
      start: a.start,
    }
    if (op === 'revoke') {
      check(person === share.owner, '只能撤回自己的共享', 403)
      s.transaction(() => {
        s.run('DELETE FROM directories WHERE id=?', share.id)
        s.event(t, 'share', person, '已撤回目录 · ' + share.alias)
      })
      notify(t.owner)
      if (online(d.id)) await ask(d.id, 'folder.revoke', args)
      return { ok: true }
    }
    if (op === 'list' || op === 'read') {
      const data = await ask(d.id, 'folder.' + op, args)
      active(s.room(person, t.id), share.id)
      return data
    }
    if (op === 'publish') return publish(d, share, args)
    if (op === 'propose') {
      const text = a.text
      check(typeof text === 'string' && Buffer.byteLength(text) <= 32768, '提案仅支持 32 KiB 以内的文本')
      const before = await ask(d.id, 'folder.read', { ...args, offset: 0, sha256: str(a.sha256, 64) })
      check(!before.binary && before.size <= 32768, '源文件不是可编辑的小型文本')
      const current = s.room(person, t.id)
      active(current, share.id)
      const p: Proposal = {
        id: randomUUID(),
        shareId: share.id,
        author: person,
        path: str(args.path),
        base: before.sha256,
        before: before.text,
        text,
        status: 'pending',
      }
      s.transaction(() => {
        s.run('INSERT INTO proposals VALUES(?,?,?)', p.id, t.id, JSON.stringify(p))
        s.event(current, 'proposal', person, '提交变更提案 · ' + p.path)
      })
      notify(t.owner)
      return p
    }
    check(person === share.owner && ['apply', 'reject'].includes(op), '仅目录所有者可以处理提案', 403)
    const p = list(t).proposals.find((p) => p.id === a.id && p.shareId === share.id)
    check(p?.status === 'pending', '提案已处理', 409)
    if (op === 'apply') {
      const result = await ask(d.id, 'folder.apply', {
        ...args,
        path: p.path,
        text: p.text,
        sha256: p.base,
      })
      p.result = result.sha256
    }
    p.status = op === 'apply' ? 'applied' : 'rejected'
    s.transaction(() => {
      s.run('UPDATE proposals SET data=? WHERE id=?', JSON.stringify(p), p.id)
      s.event(s.load(t.id), 'proposal', person, (op === 'apply' ? '已应用' : '已拒绝') + ' · ' + p.path)
    })
    notify(t.owner)
    return p
  }
  return { active, list, add, handle }
}
