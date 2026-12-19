import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { store, hash } from '../apps/hub/src/store.ts'
import { rooms } from '../apps/hub/src/rooms.ts'
import { replyTo } from '../apps/hub/src/message-actions.ts'
import { draftScope } from '../apps/hub/src/message-files.ts'
import { uploads } from '../apps/hub/src/uploads.ts'
import { type Command, type Device } from '../packages/protocol/index.ts'

test('聊天 · 引用固定版本、个人修订、按原问题分组及只讨论的重新生成', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sc-message-'))
  const db = store(root)
  t.after(() => {
    db.db.close()
    rmSync(root, { recursive: true })
  })
  const service = rooms(db, () => true)
  const owner = 'author',
    guest = 'reader',
    project = 'Demo'
  const d: Device = {
    id: 'node',
    name: 'machine',
    version: 1,
    online: true,
    enabled: true,
    chatPermissions: true,
    chatFiles: true,
    workspaces: [{ id: 'w', alias: 'workspace', base: '', project }],
    runtimes: [
      { kind: 'codex', version: '1', delivery: 'steer' },
      { kind: 'claude', version: '1', delivery: 'queue' },
    ],
  }
  db.run('INSERT INTO devices VALUES(?,?,?,?)', d.id, owner, randomUUID(), JSON.stringify(d))
  const peers = d.runtimes.map((x) => ({ nodeId: d.id, workspaceId: 'w', agent: x.kind }))
  const { id } = service.create(owner, { discussion: true, goal: '原始提问', peers, project })
  db.run('INSERT INTO shares VALUES(?,?,?,?)', owner, project, id, guest)
  const get = () => db.load(id)
  const event = () => db.events(id)
  const commands = () =>
    db.all<Command>('SELECT command AS data FROM commands WHERE task=? ORDER BY rowid', id)
  const apply = (args: object, by = owner) =>
    db.transaction(() =>
      service.user(db.room(by, id), { revision: 1, messageId: randomUUID(), ...args }, by),
    )
  const finish = (cmd: Command, text = '答复') => {
    service.receipt(d, { id: randomUUID(), commandId: cmd.commandId, stage: 'completed', text })
    return event().find((x) => x.kind === 'completed' && x.runId === cmd.runId)!
  }
  const [me, other] = get().members
  const [first, second] = commands()
  const answer1 = finish(first, '第一条答复')
  const answer2 = finish(second, '第二条答复')
  assert.equal(answer1.sourceSeq, 1)
  assert.equal(answer2.sourceSeq, 1)
  assert.equal(answer1.sourceSeq, db.runs(id)[0].sourceSeq)

  // Use a real uploaded attachment with the original message.
  const upload = uploads(db, root),
    scope = draftScope(owner)
  const file = Buffer.from('sample')
  const info = {
    name: 'note.txt',
    size: file.length,
    kind: 'file' as const,
    sha256: hash(file),
    base: '',
  }
  const key = upload.start(scope, info).id
  upload.chunk(scope, key, 0, file)
  upload.finish(scope, key, (meta) => ({
    ...meta,
    id: key,
    memberId: owner,
    revision: 1,
    inputs: [],
    runId: '',
  }))
  apply({
    action: 'message',
    text: '引用答复再问',
    targets: [me.id, 'user:' + guest],
    replyTo: answer1.seq,
    uploadIds: [key],
  })
  const original = event().findLast((x) => x.kind === 'message')!
  const cmd = commands().at(-1)!
  assert.equal(original.replyTo, answer1.seq)
  assert.match(cmd.prompt, /第一条答复/)
  assert.ok(cmd.prompt.endsWith('引用答复再问'))
  assert.equal(cmd.attachments?.[0].name, 'note.txt')
  assert.throws(() => replyTo(db, get(), event().find((x) => x.kind === 'queued')!.seq), /公开消息/)
  assert.throws(() => apply({ action: 'message', text: 'invalid', replyTo: -1 }), /序号/)
  assert.throws(() => apply({ action: 'message', text: 'invalid', replyTo: 1e9 }), /序号/)
  const answer = finish(cmd)
  const count = commands().length
  const edit = {
    action: 'edit_message',
    seq: original.seq,
    expectedSeq: original.seq,
    text: '更正后的问题',
    messageId: randomUUID(),
  }
  assert.throws(() => apply(edit, guest), /本人/)
  assert.throws(() => apply({ ...edit, seq: answer.seq }), /本人/)
  apply({ ...edit, targets: [other.id], once: [other.id], uploadIds: ['forged'] })
  apply(edit)
  assert.equal(commands().length, count)
  const changed = event().filter((e) => e.editOf === original.seq)
  assert.equal(changed.length, 1)
  const revision = changed[0]
  assert.equal(revision.text, edit.text)
  assert.deepEqual(
    event().find((e) => e.seq === original.seq),
    original,
  )
  assert.ok(!revision.execution)
  assert.throws(() => apply({ ...edit, messageId: randomUUID(), text: '冲突' }), /新版本/)

  // A later grant cannot enable operation replay, change the AI or the referenced file.
  apply({ action: 'chat_permission', enabled: true, target: me.id })
  const again = {
    action: 'regenerate',
    messageId: randomUUID(),
    seq: answer.seq,
    expectedSeq: revision.seq,
    targets: [other.id],
    once: [me.id],
    execution: { scope: 'room' },
    uploadIds: ['forged'],
  }
  assert.throws(() => apply(again, guest), /仅原提问者|开放提问/)
  assert.throws(() => apply({ ...again, expectedSeq: original.seq }), /新版本/)
  apply(again)
  apply(again)
  assert.equal(commands().length, count + 1)
  const retry = commands().at(-1)!
  assert.equal(retry.execution, undefined)
  assert.equal(retry.memberId, me.id)
  assert.equal(retry.sourceSeq, revision.seq)
  assert.deepEqual(retry.attachments, cmd.attachments)
  assert.match(retry.prompt, /第一条答复/)
  assert.ok(retry.prompt.endsWith(edit.text))
  const newAnswer = finish(retry)
  apply({ ...again, messageId: randomUUID(), seq: newAnswer.seq })
  assert.equal(commands().at(-1)!.sourceSeq, revision.seq)
  assert.ok(!commands().at(-1)!.execution)
  finish(commands().at(-1)!)
  apply({ action: 'message', text: '确认授权', targets: [me.id], replyTo: revision.seq })
  const executed = commands().at(-1)!
  assert.equal(executed.execution?.scope, 'room')
  assert.match(executed.prompt, /更正后的问题/)
  const done = finish(executed)
  assert.throws(
    () => apply({ action: 'regenerate', seq: done.seq, expectedSeq: executed.sourceSeq }),
    /纯讨论/,
  )
  const notices = db.db.prepare('SELECT seq FROM mentions WHERE task=? AND person=?').all(id, guest)
  assert.deepEqual(
    notices.map((x) => x.seq),
    [original.seq],
  )
  apply({ action: 'withdraw', target: me.id })
  assert.throws(() => apply({ ...again, messageId: randomUUID() }), /已退出/)
})
