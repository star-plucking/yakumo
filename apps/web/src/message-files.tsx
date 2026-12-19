import { useEffect, useRef, useState, type DragEvent, type ClipboardEvent } from 'react'
import { FileText, Paperclip, X, Download } from 'lucide-react'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { chunkSize, type Task, type Upload } from '../../../packages/protocol/index.ts'
import { api, fileSize } from './ui.tsx'

async function upload(file: File, progress: (s: string) => void) {
  const hash = sha256.create()
  progress('校验 ' + file.name)
  for (let n = 0; n < file.size; n += chunkSize)
    hash.update(new Uint8Array(await file.slice(n, n + chunkSize).arrayBuffer()))
  const digest = bytesToHex(hash.digest())
  const { id, offset } = await api<Upload>('/message-files', {
    name: file.name,
    size: file.size,
    sha256: digest,
  })
  for (let n = offset; n < file.size;) {
    progress('上传 ' + file.name + ' · ' + Math.floor((n / file.size) * 100) + '%')
    const res = await fetch('/api/message-files/' + id + '?offset=' + n, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: file.slice(n, n + chunkSize),
    })
    const next = await res.json()
    if (!res.ok) throw Error(next.error)
    n = next.offset
  }
  const saved = await api<{ id: string; sha256: string }>('/message-files/' + id + '/finish', {})
  if (saved.sha256 !== digest) throw Error('文件校验失败')
  return saved.id
}

function Thumbnail({ file }: { file: File }) {
  const [url, show] = useState('')
  useEffect(() => {
    const src = URL.createObjectURL(file)
    show(src)
    return () => URL.revokeObjectURL(src)
  }, [file])
  return url ? <img alt={file.name} src={url} /> : null
}

export function useMessageFiles(initial: File[] = []) {
  const [items, set] = useState<File[]>(initial)
  const [progress, status] = useState('')
  const [error, fail] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const lock = useRef(false)
  function add(list: FileList) {
    if (!list.length || lock.current) return
    const next = [...items, ...Array.from(list)]
    if (next.length > 8) {
      fail('每条消息最多 8 个文件')
      return
    }
    if (next.some((f) => f.type.startsWith('image/') && f.size > 12 * 1024 * 1024)) {
      fail('单张图片请控制在 12 MiB 以内')
      return
    }
    set(next)
    fail('')
  }
  async function stage() {
    if (lock.current) return
    lock.current = true
    fail('')
    try {
      const ids: string[] = []
      for (const file of items) ids.push(await upload(file, status))
      return ids
    } catch (e) {
      fail((e as Error).message)
    } finally {
      lock.current = false
      status('')
    }
  }
  const receive = {
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer.types.includes('Files')) e.preventDefault()
    },
    onDrop: (e: DragEvent) => {
      if (e.dataTransfer.files.length) {
        e.preventDefault()
        add(e.dataTransfer.files)
      }
    },
    onPaste: (e: ClipboardEvent) => {
      if (e.clipboardData.files.length) {
        e.preventDefault()
        add(e.clipboardData.files)
      }
    },
  }
  const button = (
    <button
      className="plain add-message-file"
      type="button"
      title="添加文件，也可以拖拽或粘贴截图"
      aria-label="添加消息附件"
      disabled={!!progress}
      onClick={() => picker.current?.click()}
    >
      <Paperclip />
    </button>
  )
  const preview = (
    <>
      <input
        hidden
        type="file"
        multiple
        ref={picker}
        aria-label="选择消息附件"
        onChange={(e) => {
          if (e.target.files) add(e.target.files)
          e.target.value = ''
        }}
      />
      {!!items.length && (
        <div className="pending-files">
          {items.map((f, i) => (
            <div key={i}>
              {/image\/(png|jpeg|webp|gif)$/.test(f.type) ? <Thumbnail file={f} /> : <FileText />}
              <span>
                <strong>{f.name}</strong>
                <small>{fileSize(f.size)}</small>
              </span>
              <button
                className="plain"
                type="button"
                aria-label={'移除附件 ' + f.name}
                disabled={!!progress}
                onClick={() => {
                  set(items.filter((_, j) => j !== i))
                  fail('')
                }}
              >
                <X />
              </button>
            </div>
          ))}
        </div>
      )}
      {progress && <small className="transfer-note">{progress}</small>}
      {error && (
        <div role="alert">
          {error}
          <button type="button" className="plain" onClick={() => fail('')}>
            <X />
          </button>
        </div>
      )}
    </>
  )
  return {
    button,
    preview,
    receive,
    stage,
    clear: () => {
      set([])
      fail('')
    },
    items,
    count: items.length,
    busy: !!progress,
    hasImage: items.some((f) => f.type.startsWith('image/')),
  }
}

export function MessageFiles({ task, ids }: { task: Task; ids: string[] }) {
  const [large, view] = useState('')
  return (
    <div className="message-files">
      {ids.map((id) => {
        const f = task.artifacts.find((a) => a.id === id)
        if (!f) return null
        const href = '/api/tasks/' + task.id + '/files/' + id
        return (
          <div className="message-file" key={id}>
            {f.mimeType && (
              <button
                type="button"
                className="plain file-preview"
                aria-label={'预览 ' + f.name}
                onClick={() => view(href + '?preview=1')}
              >
                <img loading="lazy" src={href + '?preview=1'} alt={f.name} />
              </button>
            )}
            <a href={href} download={f.name} title={f.name}>
              <Download />
              <strong>{f.name}</strong>
              <small>{fileSize(f.size)}</small>
            </a>
          </div>
        )
      })}
      {large && (
        <div
          className="modal message-picture"
          role="dialog"
          aria-label="图片预览"
          onClick={() => view('')}
          onKeyDown={(e) => {
            if (e.key === 'Escape') view('')
          }}
        >
          <button className="plain" autoFocus aria-label="关闭图片预览">
            <X />
          </button>
          <img alt="附件原图" src={large} />
        </div>
      )}
    </div>
  )
}
