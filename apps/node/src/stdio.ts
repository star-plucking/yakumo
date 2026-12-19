import { createConnection } from 'node:net'
const connection = createConnection(process.argv[2])
process.stdin.pipe(connection).pipe(process.stdout)
connection.on('close', () => process.stdin.destroy())
