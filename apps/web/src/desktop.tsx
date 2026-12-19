import brand from '../../../packages/protocol/brand.json' with { type: 'json' }
import { useEffect, useState } from 'react'
import { Download, FolderOpen, GitBranch, Monitor, Network, Trash2 } from 'lucide-react'
import type { Worktree, Room, Device } from '../../../packages/protocol/index.ts'
import { names, type Home } from './catalog.ts'

export async function json<T>(path: string, body?: object): Promise<T> {
  const r = await fetch(
    '/api' + path,
    body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {},
  )
  const data = await r.json()
  if (!r.ok) throw new Error(data.error)
  return data
}
export async function launch(kind: 'identify' | 'choose' | 'share', taskId?: string) {
  const { id } = await json<{ id: string }>('/local-links', { kind, taskId })
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(location.origin))
  const hub = Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('')
  location.href = 'collab://link/' + hub + '/' + id
}
export function Pair({ code, go }: { code: string; go: (id: string) => void }) {
  const [info, setInfo] = useState<{ name: string; account: string; agents: (keyof typeof names)[] }>()
  const [error, setError] = useState('')
  useEffect(() => {
    json<typeof info>('/device-pairings/' + code)
      .then(setInfo)
      .catch((e) => setError(e.message))
  }, [code])
  return (
    <main className="draft">
      <div className="pair">
        <span className="icon">
          <Monitor />
        </span>
        <h1>绑定执行机</h1>
        {info && (
          <>
            <p>核对助手上显示的设备与下方核对码。</p>
            <code>{code}</code>
            <section>
              {info.name} · {info.account}
              <br />
              {location.origin}
              <br />
              {info.agents.map((k) => names[k]).join(' / ') || '仅运行登记动作'}
            </section>
            <p>绑定后，当前账号可在这台设备登记的项目中派工，托管会话默认请求完全访问。</p>
            <button
              className="primary"
              onClick={async () => {
                try {
                  await json('/device-approve', { code })
                  go('devices')
                } catch (e) {
                  setError((e as Error).message)
                }
              }}
            >
              绑定到我的账号
            </button>
          </>
        )}
        {error && <p className="danger">{error}</p>}
      </div>
    </main>
  )
}
export function DesktopSetup({ home }: { home: Home }) {
  const local = home.devices.find((d) => d.id === home.local?.nodeId)
  const [msg, set] = useState('')
  return (
    <div className="setup">
      <strong>{local ? '本机 · ' + local.name : '接入这台电脑'}</strong>
      <p>
        安装 {brand.name} 助手后，在项目目录运行 <code>collab .</code> 或从托盘打开文件夹。
      </p>
      <div>
        <a href="/downloads/collab-linux-x64.tar.gz" download>
          <Download />
          Linux x64 助手
        </a>
        <a href="#install" target="_blank" rel="noopener">
          安装说明
        </a>
        <button
          onClick={async () => {
            await launch('identify')
            set('已请求打开本机助手。')
          }}
        >
          <Network />
          识别本机
        </button>
      </div>
      {!local && (
        <small>
          {msg} 解压后在助手目录运行 <code>./install.sh {location.origin}</code>
        </small>
      )}
    </div>
  )
}
export function Locations({ device }: { device: Device }) {
  const [items, set] = useState<Worktree[]>()
  const [error, fail] = useState('')
  async function load(remove?: string) {
    fail('')
    try {
      if (remove) await json('/local/trees', { nodeId: device.id, remove })
      set(await json<Worktree[]>('/local/trees', { nodeId: device.id }))
    } catch (e) {
      fail((e as Error).message)
    }
  }
  return (
    <div className="trees">
      <button className="link" onClick={() => load()}>
        <GitBranch />
        管理独立工作树
      </button>
      {items && !items.length && <small>没有独立工作树</small>}
      {items?.map((t) => (
        <div key={t.id}>
          <a href={'#' + t.taskId}>
            {t.alias} · {t.base.slice(0, 8)}
          </a>
          <small>{t.active ? '任务使用中' : t.dirty ? '保留改动' : '可清理'}</small>
          <button
            className="plain"
            title="清理干净工作树"
            disabled={t.active || t.dirty}
            onClick={() => confirm('仅移除这份干净的独立工作树？') && load(t.id)}
          >
            <Trash2 />
          </button>
        </div>
      ))}
      {error && <small className="danger">{error}</small>}
    </div>
  )
}
export function ChooseFolder() {
  const [msg, set] = useState('')
  return (
    <div className="choose-folder">
      <button
        type="button"
        onClick={async () => {
          await launch('choose')
          set('请在这台电脑的助手中选择目录。')
        }}
      >
        <FolderOpen />
        在本机打开项目
      </button>
      <small>{msg}</small>
    </div>
  )
}
export function GrantedJobs({ room, act }: { room: Room; act: (a: object) => Promise<boolean> }) {
  const members = room.task.members.filter((m) => m.grant && !m.binding)
  const [who, pick] = useState('')
  const [goal, change] = useState('')
  const [inputs, select] = useState<string[]>([])
  if (!members.length) return null
  return (
    <details className="jobs">
      <summary>派给协作者的 Agent · {members.length}</summary>
      <select aria-label="接收分工的成员" value={who} onChange={(e) => pick(e.target.value)}>
        <option value="">选择成员</option>
        {members.map((m) => (
          <option key={m.id} value={m.id}>
            {m.sponsor} · {names[m.agent]} / {m.nodeName}
          </option>
        ))}
      </select>
      <textarea
        rows={2}
        value={goal}
        onChange={(e) => change(e.target.value)}
        placeholder="分工目标和交付要求"
      />
      {room.task.artifacts
        .filter((f) => f.revision === room.task.revision)
        .map((f) => (
          <label key={f.id}>
            <input
              type="checkbox"
              checked={inputs.includes(f.id)}
              onChange={(e) =>
                select(e.target.checked ? [...inputs, f.id] : inputs.filter((id) => id !== f.id))
              }
            />
            {f.name} · {f.sha256.slice(0, 8)}
          </label>
        ))}
      <button
        className="primary"
        disabled={!who || !goal.trim()}
        onClick={async () => {
          if (await act({ action: 'delegate_member', target: who, goal, inputs })) {
            change('')
            select([])
          }
        }}
      >
        派发本次分工
      </button>
    </details>
  )
}
