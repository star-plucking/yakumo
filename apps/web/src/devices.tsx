import { useState } from 'react'
import { Monitor, Plus, X } from 'lucide-react'
import { api } from './ui.tsx'
import { names, type Home, type Run, type Navigate } from './catalog.ts'
import { DesktopSetup, Locations } from './desktop.tsx'
export function Devices({
  home,
  busy,
  run,
  go,
  close,
}: {
  home: Home
  busy: boolean
  run: Run
  go: Navigate
  close: () => void
}) {
  const [code, setCode] = useState('')
  return (
    <div className="modal">
      <div>
        <header>
          <h2>我的设备</h2>
          <button
            className="link"
            onClick={() => {
              close()
              go('teams')
            }}
          >
            共享到团队
          </button>
          <button aria-label="关闭" className="plain" onClick={() => close()}>
            <X />
          </button>
        </header>
        <DesktopSetup home={home} />
        {home.devices.map((d) => (
          <section key={d.id}>
            <h3>
              <Monitor />
              {d.name}
              <small>
                {d.enabled
                  ? d.online
                    ? d.paused
                      ? '暂停接单'
                      : '在线'
                    : '离线'
                  : d.revokedAt
                    ? '已撤销'
                    : '等待设备确认'}
              </small>
            </h3>
            {d.runtimes.map((r) => (
              <p key={r.kind}>
                {names[r.kind]} · {r.version} {d.manager === r.kind && <em>大主管</em>}{' '}
                {r.blocked && <em className="danger">{r.blocked}</em>}
              </p>
            ))}
            {d.actions?.map((a) => (
              <p key={a.workspaceId + a.id}>
                动作 · {a.id} · {a.version}
              </p>
            ))}
            {d.online && (
              <button
                className="link"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await api('/devices/' + d.id + '/probe', {})
                  })
                }
              >
                重新检测客户端
              </button>
            )}
            {d.enabled && d.consult && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  style={{ width: 'auto' }}
                  type="checkbox"
                  disabled={busy}
                  checked={!!d.remoteReview}
                  onChange={(e) => {
                    const enabled = e.target.checked
                    void run(async () => {
                      await api('/devices/' + d.id + '/remote-review', { enabled })
                    })
                  }}
                />
                接受本人其他设备的同项目只读联审
              </label>
            )}
            {d.online && <Locations device={d} />}
            {d.workspaces.map((w) => (
              <small key={w.id}>
                {w.project} / {w.alias} {w.missing ? ' · 目录失效，请重新选择' : ''}　
                {w.base.slice(0, 10)}
              </small>
            ))}
            {d.enabled && (
              <button
                className="link danger"
                onClick={() =>
                  confirm('撤销 ' + d.name + ' 的派工授权并停止托管会话？') &&
                  run(async () => {
                    await api('/devices/' + d.id + '/revoke', {})
                  })
                }
              >
                撤销授权
              </button>
            )}
          </section>
        ))}
        <button
          className="primary"
          onClick={() => run(async () => setCode((await api<{ code: string }>('/pairs', {})).code))}
        >
          <Plus /> 生成配对码
        </button>
        {code && (
          <>
            <p>在执行机上配对，5 分钟内有效，仅能使用一次。</p>
            <code>{code}</code>
          </>
        )}
      </div>
    </div>
  )
}
