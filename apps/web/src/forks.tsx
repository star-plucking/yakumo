import { useState } from 'react'
import { Split, Plus, Trash2, X } from 'lucide-react'
import type { Fork, Task } from '../../../packages/protocol/index.ts'
import { type Target, type Act, targetKey, targetName, hostLabel } from './catalog.ts'

export const validForks = (rows: Fork[]) =>
  rows.every((r) => r.name.trim() && r.goal.trim()) &&
  new Set(rows.map((r) => r.name.trim())).size === rows.length
export const defaultForks = (): Fork[] => [
  { name: '代码评审', goal: '独立检查实现和边界条件，指出具体问题。' },
  { name: '测试验证', goal: '设计并运行针对性测试，提交验证结果。' },
]
export function Forks({
  rows,
  change,
  chat = false,
  git = false,
}: {
  rows: Fork[]
  change: (rows: Fork[]) => void
  chat?: boolean
  git?: boolean
}) {
  function edit(i: number, value: Partial<Fork>) {
    change(rows.map((row, j) => (j === i ? { ...row, ...value } : row)))
  }
  return (
    <section className="forks">
      <header>
        <Split />
        <strong>临时分身</strong>
        <button type="button" className="link" onClick={() => change([...rows, { name: '', goal: '' }])}>
          <Plus />
          再加一个
        </button>
      </header>
      <small>
        {chat
          ? '每个分身都用独立会话参与讨论。'
          : git
            ? '各分身从当前提交创建独立工作树，不带入未提交修改。结果收齐后由主控汇总。'
            : '每个分身独立接收目标。普通目录内的执行会排队，结果收齐后由主控汇总。'}
      </small>
      {rows.map((r, i) => (
        <div key={i} className="fork-row">
          <input
            aria-label={'分身名称 ' + (i + 1)}
            required
            maxLength={32}
            value={r.name}
            placeholder="角色名称"
            onChange={(e) => edit(i, { name: e.target.value })}
          />
          <textarea
            aria-label={'分身职责 ' + (i + 1)}
            required
            rows={2}
            maxLength={1600}
            value={r.goal}
            placeholder={chat ? '从哪个角度参与讨论' : '分工目标'}
            onChange={(e) => edit(i, { goal: e.target.value })}
          />
          <button
            type="button"
            className="plain"
            aria-label={'移除分身 ' + (i + 1)}
            onClick={() => change(rows.filter((_, j) => i !== j))}
          >
            <Trash2 />
          </button>
        </div>
      ))}
      {new Set(rows.map((r) => r.name.trim())).size !== rows.length && (
        <small className="danger">每个分身需要不同的名字。</small>
      )}
    </section>
  )
}
export function SplitTask({ task, act, git }: { task: Task; act: Act; git: boolean }) {
  const [rows, change] = useState<Fork[]>([])
  const [busy, lock] = useState(false)
  const [file, attach] = useState('')
  return (
    <>
      <button className="plain" onClick={() => change(defaultForks())}>
        <Split />
        临时分身
      </button>
      {!!rows.length && (
        <div className="modal">
          <div role="dialog" aria-label="临时分身" className="split-modal">
            <header>
              <h2>为本次任务添加 Codex 分身</h2>
              <button className="plain" aria-label="关闭" onClick={() => change([])}>
                <X />
              </button>
            </header>
            <Forks rows={rows} change={change} git={git} />
            {task.artifacts.some((a) => a.revision === task.revision) && (
              <label>
                输入文件
                <select value={file} onChange={(e) => attach(e.target.value)}>
                  <option value="">不指定附件</option>
                  {task.artifacts
                    .filter((a) => a.revision === task.revision)
                    .map((a) => (
                      <option value={a.id} key={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <button
              className="primary"
              disabled={busy || !validForks(rows)}
              onClick={async () => {
                lock(true)
                if (await act({ action: 'fork_codex', forks: rows, inputs: file ? [file] : [] })) {
                  change([])
                  attach('')
                }
                lock(false)
              }}
            >
              启动 {rows.length} 个分身
            </button>
          </div>
        </div>
      )}
    </>
  )
}
export function ChatFork({ sources, act }: { sources: Target[]; act: Act }) {
  const [open, show] = useState(false)
  const [key, choose] = useState('')
  const [name, setName] = useState('')
  const [goal, setGoal] = useState('')
  const [busy, lock] = useState(false)
  const [notice, warn] = useState('')
  const source = sources.find((x) => targetKey(x) === key)
  if (!sources.length && !open) return null
  return (
    <>
      <button
        className="plain"
        onClick={() => {
          choose(targetKey(sources[0]))
          show(true)
        }}
      >
        <Split />
        临时分身
      </button>
      {open && (
        <div className="modal">
          <div role="dialog" aria-label="添加临时分身">
            <header>
              <h2>邀请一个临时分身</h2>
              <button className="plain" aria-label="关闭" onClick={() => show(false)}>
                <X />
              </button>
            </header>
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                if (!source) return
                lock(true)
                if (await act({ action: 'add_peer', ...source, fork: { name, goal } })) {
                  show(false)
                  setName('')
                  setGoal('')
                } else warn('未能加入，请检查分身名称及共享状态。')
                lock(false)
              }}
            >
              <label>
                来源
                <select value={source ? key : ''} onChange={(e) => choose(e.target.value)}>
                  {!source && (
                    <option value="" disabled>
                      来源已失效
                    </option>
                  )}
                  {sources.map((x) => (
                    <option key={targetKey(x)} value={targetKey(x)}>
                      {targetName(x)} · {hostLabel(x)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                分身名称
                <input
                  maxLength={32}
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如，接口复核"
                />
              </label>
              <label>
                本次职责
                <textarea
                  rows={3}
                  maxLength={1600}
                  required
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  placeholder="从哪个角度参与这次讨论？"
                />
              </label>
              {notice && <small className="danger">{notice}</small>}
              <button className="primary" disabled={busy || !source || !name.trim() || !goal.trim()}>
                加入并回复
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  )
}
