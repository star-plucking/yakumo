import { useState } from 'react'
import { Sparkles, X, UsersRound } from 'lucide-react'
import type { Room } from '../../../packages/protocol/index.ts'
import type { Home, Act } from './catalog.ts'

export function GroupHost({
  home,
  room,
  act,
  busy,
}: {
  home: Home
  room: Room
  act: Act
  busy: boolean
}) {
  const { task: t } = room
  const mod = t.moderator
  const [open, show] = useState(false)
  const [shared, include] = useState(false)
  const device = home.devices.find((d) => d.online && d.manager === 'dsh' && d.groupRouting && !d.paused)
  const provider = mod?.owner === home.owner
  const mayEnable = !!device && (!mod || provider) && (!!t.teamId || t.owner === home.owner)
  const mayDisable = !!mod && (provider || t.owner === home.owner)
  async function update(enabled: boolean) {
    if (await act({ action: 'moderator', enabled, includeShared: enabled && shared })) show(false)
  }
  if (!mod && !mayEnable) return null
  return (
    <>
      <button
        className={'plain group-host' + (mod ? ' active' : '')}
        aria-label="群聊大总管"
        aria-pressed={!!mod}
        onClick={() => {
          include(mod?.includeShared ?? !!t.teamId)
          show(true)
        }}
        title="群聊大总管"
      >
        <Sparkles />
        <span>{mod ? (room.moderatorOnline ? '大总管' : '总管离线') : '添加大总管'}</span>
      </button>
      {open && (
        <div className="modal">
          <div className="moderator-panel" role="dialog" aria-label="群聊大总管">
            <header>
              <h2>群聊大总管</h2>
              <button className="plain" aria-label="关闭" onClick={() => show(false)}>
                <X />
              </button>
            </header>
            <div className="host-card">
              <span className="avatar chief">
                <Sparkles />
              </span>
              <div>
                <strong>
                  {mod ? (room.moderatorOnline ? '自动选人已开启' : '大总管暂时离线') : '按需选择回答者'}
                </strong>
                <small>
                  {mod ? mod.owner + ' 提供 · DeepSeek Harness' : device?.name + ' · DeepSeek Harness'}
                </small>
              </div>
            </div>
            <p>
              没人被 @ 时，大总管会结合最近的群聊和成员职责，选择一位或多位
              AI，也可以让大家继续聊天。明确点名时只通知所选成员。
            </p>
            {t.teamId && (
              <label className="grant">
                <input
                  type="checkbox"
                  checked={shared}
                  disabled={!mayEnable}
                  onChange={(e) => include(e.target.checked)}
                />
                <UsersRound />
                允许邀请同项目已共享的 AI
              </label>
            )}
            <small>只处理开启后的群聊消息。关闭后，未点名的消息由群内可用 AI 一起接收。</small>
            <div className="host-actions">
              {mayDisable && (
                <button className="danger" disabled={busy} onClick={() => update(false)}>
                  关闭大总管
                </button>
              )}
              {mayEnable && (
                <button
                  className="primary"
                  disabled={busy || !!(mod && mod.includeShared === shared && room.moderatorOnline)}
                  onClick={() => update(true)}
                >
                  {mod ? '保存设置' : '开启大总管'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
