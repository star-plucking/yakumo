import { store } from './store.ts'
import { readFileSync } from 'node:fs'
const db = store(process.env.COLLAB_HUB_DIR ?? '.data/hub')
db.createUser(process.argv[2], readFileSync(0, 'utf8').trim())
db.db.close()
