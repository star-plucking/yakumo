import { useState, useRef } from 'react'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  ArrowLeft,
  Check,
  Download,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Paperclip,
  Pause,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react'
import {
  chunkSize,
  type Room,
  type Share,
  type FileEntry,
  type Upload as Progress,
  type Artifact,
} from '../../../packages/protocol/index.ts'
import type { Home } from './catalog.ts'
import { fileSize } from './ui.tsx'
import { json, launch } from './desktop.tsx'

type Preview = {
  size: number
  sha256: string
  text: string
  binary: boolean
  offset: number
  next: number
}
type Listing = { files: FileEntry[]; total: number }
export function FilePanel({ room, home }: { room: Room; home: Home }) {
  const { task: t, folders = [], proposals = [] } = room
  const base = '/tasks/' + t.id
  const active = ['working', 'waiting', 'review'].includes(t.state)
  const [picking, setPicking] = useState(false)
  const [visible, show] = useState(false)
  const [id, setId] = useState('')
  const [listing, setList] = useState<Listing>()
  const [dir, setDir] = useState('')
  const [path, setPath] = useState('')
  const [query, search] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [edit, change] = useState<string>()
  const [msg, setMsg] = useState('')
  const [error, fail] = useState('')
  const [device, pick] = useState('')
  const [file, select] = useState<File>()
  const [progress, update] = useState(0)
  const [uploading, setUploading] = useState(false)
  const paused = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const share = folders.find((f) => f.id === id)
  const online = home.devices.filter((d) => d.online)
  const target = device || home.local?.nodeId || online[0]?.id
  async function run(fn: () => Promise<void>) {
    setMsg('')
    fail('')
    try {
      await fn()
    } catch (e) {
      fail((e as Error).message)
    }
  }
  const op = <T,>(body: object) => json<T>(base + '/folder', { shareId: id, ...body })
  async function browse(s: Share, path = '', q = '', start = 0) {
    await run(async () => {
      const result = await op<Listing>({ shareId: s.id, op: 'list', path, query: q, start })
      setId(s.id)
      setDir(path)
      setPreview(undefined)
      change(undefined)
      search(q)
      setList(
        start && listing ? { files: [...listing.files, ...result.files], total: result.total } : result,
      )
    })
  }
  function read(path: string, offset = 0) {
    run(async () => {
      const result = await op<Preview>({
        op: 'read',
        path,
        offset,
        sha256: offset ? preview?.sha256 : undefined,
      })
      setPath(path)
      setPreview(result)
      change(undefined)
    })
  }
  async function send(f: File) {
    if (uploading || !active) return
    const patch = f.name.endsWith('.patch')
      ? prompt('作为补丁分发时请填写完整的 Git 基线提交。留空将作为普通文件保存。', '')
      : ''
    if (patch === null) return
    if (patch && !/^[a-f0-9]{40,64}$/.test(patch)) {
      fail('请输入完整 Git 提交 ID')
      return
    }
    select(f)
    setUploading(true)
    paused.current = false
    update(0)
    await run(async () => {
      setMsg('计算摘要 · ' + f.name)
      const hasher = sha256.create()
      for (let offset = 0; offset < f.size; offset += chunkSize) {
        if (paused.current) {
          setMsg('已暂停')
          return
        }
        hasher.update(new Uint8Array(await f.slice(offset, offset + chunkSize).arrayBuffer()))
      }
      const digest = bytesToHex(hasher.digest())
      const url = base + '/uploads'
      const start = await json<Progress>(url, {
        name: f.name,
        size: f.size,
        sha256: digest,
        base: patch,
        kind: patch ? 'patch' : 'file',
      })
      let offset = start.offset
      setMsg((offset ? '续传 · ' : '上传 · ') + f.name)
      while (offset < f.size) {
        if (paused.current) {
          setMsg('已暂停 · ' + fileSize(offset))
          return
        }
        const res = await fetch('/api' + url + '/' + start.id + '?offset=' + offset, {
          method: 'PUT',
          headers: { 'content-type': 'application/octet-stream' },
          body: f.slice(offset, offset + chunkSize),
        })
        const next = await res.json()
        if (!res.ok) throw new Error(next.error)
        offset = next.offset
        update(offset / f.size)
      }
      const result = start.artifact ?? (await json<Artifact>(url + '/' + start.id + '/finish', {}))
      if (result.sha256 !== digest) throw new Error('校验失败')
      setMsg('已核验 · ' + f.name + ' · ' + digest.slice(0, 10))
      select(undefined)
    })
    setUploading(false)
  }
  return (
    <>
      <button
        className="plain file-toggle"
        onClick={() => show(true)}
        title="房间文件"
        aria-label="房间文件"
      >
        {t.discussion ? <FolderOpen /> : <Paperclip />}
        {folders.length + t.artifacts.length || ''}
      </button>
      {visible && (
        <div className="modal">
          <div role="dialog" aria-label="房间文件" className="files-panel">
            <header>
              <h2>房间文件</h2>
              <button aria-label="关闭" className="plain" onClick={() => show(false)}>
                <X />
              </button>
            </header>
            {active && (
              <div className="upload-line">
                <button
                  title="选择本机文件"
                  disabled={uploading}
                  onClick={() => input.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault()
                    if (e.dataTransfer.files[0]) send(e.dataTransfer.files[0])
                  }}
                >
                  <Upload />
                  上传或拖入文件
                </button>
                <input
                  hidden
                  type="file"
                  ref={input}
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) send(f)
                    e.target.value = ''
                  }}
                />
                <button
                  onClick={() =>
                    run(async () => {
                      await launch('share', t.id)
                      setMsg('请在本机助手中选择要共享的目录。')
                    })
                  }
                >
                  <FolderPlus />
                  共享本机目录
                </button>
                <button onClick={() => setPicking(!picking)}>发布当前修改</button>
                {file &&
                  (uploading ? (
                    <button
                      onClick={() => {
                        paused.current = true
                      }}
                    >
                      <Pause />
                      暂停
                    </button>
                  ) : (
                    <button className="primary" onClick={() => send(file)}>
                      继续上传
                    </button>
                  ))}
              </div>
            )}
            {picking && active && (
              <ChangePicker
                home={home}
                base={base}
                close={(message) => {
                  setPicking(false)
                  setMsg(message)
                }}
              />
            )}
            {file && <progress value={progress} max={1} />}
            {error && <p className="danger">{error}</p>}
            {msg && <small className="file-notice">{msg}</small>}
            {active && (
              <section>
                <h4>实时目录</h4>
                {!folders.length && <small>选择目录后仅本房间可以浏览，撤回不影响已发布的版本。</small>}
                {folders.map((s) => (
                  <div key={s.id} className="share-row">
                    <button className="plain" disabled={!s.online} onClick={() => browse(s)}>
                      <Folder />
                      {s.owner} / {s.alias}
                      {!s.online ? ' · 来源离线' : ''}
                    </button>
                    {s.owner === home.owner && (
                      <button
                        className="link danger"
                        onClick={() =>
                          run(async () => {
                            await op({ shareId: s.id, op: 'revoke' })
                            setId('')
                            setMsg('已撤回目录')
                          })
                        }
                      >
                        撤回
                      </button>
                    )}
                  </div>
                ))}
                {share && listing && (
                  <div className="browser">
                    <header>
                      <button
                        className="plain"
                        aria-label="返回目录"
                        onClick={() =>
                          preview
                            ? setPreview(undefined)
                            : dir
                              ? browse(share, dir.split('/').slice(0, -1).join('/'))
                              : setId('')
                        }
                      >
                        <ArrowLeft />
                      </button>
                      <b>
                        {share.alias}/{preview ? path : dir}
                      </b>
                      <button
                        className="plain"
                        aria-label="打开最新"
                        onClick={() => (preview ? read(path) : browse(share, dir, query))}
                      >
                        <RefreshCw />
                      </button>
                    </header>
                    {preview ? (
                      <>
                        <small>
                          {fileSize(preview.size)} · SHA-256 {preview.sha256.slice(0, 16)} · 第{' '}
                          {preview.offset + 1} 字节起
                        </small>
                        {edit === undefined ? (
                          <pre>
                            {preview.binary ? '二进制文件，可固定后下载' : preview.text || '空文件'}
                          </pre>
                        ) : (
                          <textarea rows={8} value={edit} onChange={(e) => change(e.target.value)} />
                        )}
                        <div className="upload-line">
                          {preview.next < preview.size && preview.next > preview.offset && (
                            <button onClick={() => read(path, preview.next)}>下一段</button>
                          )}
                          {preview.size <= 32768 &&
                            !preview.binary &&
                            (edit === undefined ? (
                              <button onClick={() => change(preview.text)}>提出修改</button>
                            ) : (
                              <button
                                onClick={() =>
                                  run(async () => {
                                    await op({ op: 'propose', path, text: edit, sha256: preview.sha256 })
                                    change(undefined)
                                    setMsg('提案已提交，等待目录所有者处理')
                                  })
                                }
                              >
                                提交提案
                              </button>
                            ))}
                          <button
                            className="primary"
                            onClick={() =>
                              run(async () => {
                                await op({ op: 'publish', path, sha256: preview.sha256 })
                                setMsg('已固定此版本')
                              })
                            }
                          >
                            <Check />
                            固定此版本
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <form
                          className="search-files"
                          onSubmit={(e) => {
                            e.preventDefault()
                            browse(share, dir, query)
                          }}
                        >
                          <input
                            value={query}
                            onChange={(e) => search(e.target.value)}
                            placeholder="搜索当前目录文件名"
                          />
                          <button>搜索</button>
                        </form>
                        {listing.files.map((f) => (
                          <button
                            className="plain item"
                            key={f.name}
                            onClick={() => {
                              const path = [dir, f.name].filter(Boolean).join('/')
                              if (f.directory) browse(share, path)
                              else read(path)
                            }}
                          >
                            {f.directory ? <FolderOpen /> : <FileText />}
                            <span>{f.name}</span>
                            <small>{f.directory ? '目录' : fileSize(f.size)}</small>
                          </button>
                        ))}
                        {!listing.total && <small>没有匹配的条目</small>}
                        {listing.total > listing.files.length && (
                          <button onClick={() => browse(share, dir, query, listing.files.length)}>
                            加载更多
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </section>
            )}
            {!!proposals.length && (
              <section>
                <h4>变更提案</h4>
                {proposals.map((p) => (
                  <details key={p.id}>
                    <summary>
                      {p.path} · {p.author} ·{' '}
                      {{ pending: '待处理', applied: '已应用', rejected: '已拒绝' }[p.status]}
                    </summary>
                    <small>原摘要 {p.base}</small>
                    <pre className="before">{p.before}</pre>
                    <pre className="after">{p.text}</pre>
                    {p.status === 'pending' &&
                      folders.some((f) => f.id === p.shareId && f.owner === home.owner) && (
                        <div className="upload-line">
                          {['reject', 'apply'].map((action) => (
                            <button
                              key={action}
                              onClick={() =>
                                run(async () => {
                                  await op({ op: action, id: p.id, shareId: p.shareId })
                                  setPreview(undefined)
                                  setMsg('已处理提案')
                                })
                              }
                            >
                              {action === 'apply' ? '核对基线并应用' : '拒绝'}
                            </button>
                          ))}
                        </div>
                      )}
                  </details>
                ))}
              </section>
            )}
            <section>
              <h4>已发布版本</h4>
              {!t.artifacts.length ? (
                <small>还没有附件</small>
              ) : (
                <>
                  {!!online.length && (
                    <label>
                      保存到我的设备
                      <select value={target} onChange={(e) => pick(e.target.value)}>
                        {online.map((d) => (
                          <option value={d.id} key={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {t.artifacts
                    .slice()
                    .reverse()
                    .map((f) => (
                      <div key={f.id} className="share-row">
                        <a href={'/api' + base + '/files/' + f.id} download={f.name}>
                          <Download />
                          {f.name}
                        </a>
                        <small>
                          v{f.revision} · {fileSize(f.size)} · {f.sha256.slice(0, 8)}
                        </small>
                        {!!target && (
                          <button
                            className="plain"
                            title="保存到设备收件目录"
                            onClick={() =>
                              run(async () => {
                                setMsg('正在保存…')
                                await json(base + '/save', { file: f.id, nodeId: target })
                                setMsg('已保存到设备收件目录 · ' + f.name)
                              })
                            }
                          >
                            <HardDrive />
                            保存
                          </button>
                        )}
                      </div>
                    ))}
                </>
              )}
            </section>
          </div>
        </div>
      )}
    </>
  )
}

function ChangePicker({
  home,
  base,
  close,
}: {
  home: Home
  base: string
  close: (message: string) => void
}) {
  const choices = home.devices
    .filter((d) => d.online)
    .flatMap((d) =>
      d.workspaces
        .filter((w) => w.base && !w.missing)
        .map((w) => ({
          label: d.name + ' / ' + w.project + ' / ' + w.alias,
          nodeId: d.id,
          workspaceId: w.id,
        })),
    )
  const [which, pick] = useState('')
  const target = choices.find((w) => w.workspaceId === which)
  const [files, load] = useState<{ base: string; tracked: string[]; newFiles: string[] }>()
  const [paths, mark] = useState<string[]>([])
  const [error, fail] = useState('')
  const [busy, lock] = useState(false)
  async function read() {
    lock(true)
    fail('')
    mark([])
    try {
      load(await json(base + '/changes', target))
    } catch (e) {
      fail((e as Error).message)
    } finally {
      lock(false)
    }
  }
  async function publish() {
    lock(true)
    fail('')
    try {
      const f = await json<Artifact>(base + '/changes', { ...target, base: files!.base, paths })
      close('已生成补丁 · ' + f.name + ' · ' + f.sha256.slice(0, 10))
    } catch (e) {
      fail((e as Error).message)
    } finally {
      lock(false)
    }
  }
  return (
    <div className="pick-patch">
      <header>
        <b>从工作区发布 Git 补丁</b>
        <button className="plain" onClick={() => close('')}>
          <X />
        </button>
      </header>
      <div className="search-files">
        <select
          aria-label="补丁工作区"
          value={which}
          disabled={busy}
          onChange={(e) => {
            pick(e.target.value)
            load(undefined)
            mark([])
          }}
        >
          <option value="">选择自己的 Git 工作区</option>
          {choices.map((w) => (
            <option key={w.workspaceId} value={w.workspaceId}>
              {w.label}
            </option>
          ))}
        </select>
        <button disabled={!target || busy} onClick={read}>
          读取变更
        </button>
      </div>
      {files && (
        <>
          <small>基线 {files.base.slice(0, 10)} · 选中的变更会发布到此房间，不修改暂存区。</small>
          {!files.tracked.length && !files.newFiles.length && <small>工作区没有修改</small>}
          {[...files.tracked, ...files.newFiles].map((path) => (
            <label key={path}>
              <input
                type="checkbox"
                checked={paths.includes(path)}
                onChange={(e) =>
                  mark(e.target.checked ? [...paths, path] : paths.filter((p) => p !== path))
                }
              />
              <em>{files.newFiles.includes(path) ? '新文件' : '已跟踪'}</em>
              {path}
            </label>
          ))}
          <button className="primary" disabled={!paths.length || busy} onClick={publish}>
            发布所选变更 · {paths.length}
          </button>
        </>
      )}
      {error && <p className="danger">{error}</p>}
    </div>
  )
}
