import { build } from './server.ts'
const app = await build(process.env.COLLAB_HUB_DIR ?? '.data/hub', process.env.COLLAB_TLS ?? '.data/tls')
console.log(
  await app.listen({ host: process.env.HOST ?? '127.0.0.1', port: Number(process.env.PORT ?? 8443) }),
)
process.on('SIGTERM', () => app.close())
