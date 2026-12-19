import { createHash } from 'node:crypto'
import { closeSync, openSync, readSync } from 'node:fs'

export function fileHash(path: string) {
  const h = createHash('sha256')
  const fd = openSync(path, 'r')
  const buffer = Buffer.alloc(1024 * 1024)
  try {
    let n
    while ((n = readSync(fd, buffer))) h.update(buffer.subarray(0, n))
    return h.digest('hex')
  } finally {
    closeSync(fd)
  }
}
