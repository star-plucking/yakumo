import { DatabaseSync, backup } from 'node:sqlite'
import { mkdirSync, copyFileSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const dir = process.argv[2]
const root = process.env.COLLAB_HUB_DIR ?? '.data/hub'
mkdirSync(dir, { mode: 0o700 })
mkdirSync(join(dir, 'files'))
const db = new DatabaseSync(join(root, 'hub.sqlite'), { readOnly: true })
const snapshot = join(dir, 'hub.sqlite')
await backup(db, snapshot)
db.close()
const saved = new DatabaseSync(snapshot, { readOnly: true })
if (saved.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
  throw new Error('备份数据库校验失败')
const tasks = saved.prepare('SELECT data FROM tasks').all()
const hashes = new Set(
  tasks.flatMap((row) => {
    const { artifacts, review } = JSON.parse(row.data)
    const reads = review?.project
      ? [...review.turns, ...review.pending].flatMap((turn) => turn.reads ?? [])
      : []
    return [...artifacts, ...reads].map((f) => f.sha256)
  }),
)
for (const hash of hashes) {
  const file = join(dir, 'files', hash)
  copyFileSync(join(root, 'files', hash), file)
  if (createHash('sha256').update(readFileSync(file)).digest('hex') !== hash)
    throw new Error('附件校验失败 ' + hash)
}
saved.close()
console.log('已核验备份', dir, tasks.length, '个任务', hashes.size, '个附件')
