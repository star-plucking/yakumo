import { useState } from 'react'
import { ArrowUpRight, BookOpen, Brain, Command, PenLine, Plus, Trash2, X, Check } from 'lucide-react'
import type { Memory } from '../../../packages/protocol/index.ts'
import { managerOf, names, type Home, type Act } from './catalog.ts'
export function ManagerPanel({
  memories,
  home,
  act,
  close,
}: {
  memories: Memory[]
  home: Home
  act: Act
  close: () => void
}) {
  const recent = home.tasks.filter((t) => !t.archivedAt).slice(0, 5)
  const [editing, edit] = useState(false)
  const [label, setLabel] = useState('')
  const [existing, setExisting] = useState(false)
  const [value, setValue] = useState('')
  function start(key = '', text = '') {
    setExisting(!!key)
    setLabel(key)
    setValue(text)
    edit(true)
  }
  const device = managerOf(home)
  return (
    <aside className="details supervisor">
      <header>
        <h3>主管记忆</h3>
        <button aria-label="收起记忆" className="plain" onClick={close}>
          <X />
        </button>
      </header>
      <section>
        <div className="person">
          <span className="avatar dsh">
            <Command />
          </span>
          <div>
            <b>大主管</b> <em>{device?.online ? '在线' : '离线'}</em>
            <small>
              {device?.manager ? device.name + ' · ' + names[device.manager] : '尚未指定主管设备'}
            </small>
          </div>
        </div>
      </section>
      <section>
        <header>
          <h4>
            <Brain /> 长期记忆 <small>{memories.length}</small>
          </h4>
          <button className="plain" title="添加记忆" aria-label="添加记忆" onClick={() => start()}>
            <Plus />
          </button>
        </header>
        <small>在对话里说「请记住」，或在这里添加。仅你的账号可见。</small>
        {editing && (
          <form
            className="memo-form"
            onSubmit={async (e) => {
              e.preventDefault()
              if (await act({ action: 'remember', label, value })) edit(false)
            }}
          >
            <input
              aria-label="记忆名称"
              readOnly={existing}
              autoFocus
              maxLength={64}
              placeholder="名称，例如汇报偏好"
              required
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
            <textarea
              aria-label="记忆内容"
              maxLength={512}
              required
              rows={3}
              placeholder="希望主管记住的内容"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <div>
              <button type="button" onClick={() => edit(false)}>
                取消
              </button>
              <button className="primary">
                <Check />
                保存
              </button>
            </div>
          </form>
        )}
        {memories.map((m) => (
          <div key={m.label} className="memo">
            <header>
              <strong>{m.label}</strong>
              <button
                className="plain"
                aria-label={'编辑 ' + m.label}
                onClick={() => start(m.label, m.value)}
              >
                <PenLine />
              </button>
              <button
                className="plain"
                aria-label={'忘记 ' + m.label}
                onClick={() =>
                  confirm('忘记「' + m.label + '」？历史消息仍然可读。') &&
                  act({ action: 'forget', label: m.label })
                }
              >
                <Trash2 />
              </button>
            </header>
            <p>{m.value}</p>
          </div>
        ))}
      </section>
      <section>
        <h4>
          <BookOpen /> 最近任务
        </h4>
        {recent.map((t) => (
          <a className="shortcut" href={'#' + t.id} key={t.id}>
            <small>
              {t.project} · v{t.revision}
            </small>
            <strong>{t.title ?? t.goal}</strong>
            <ArrowUpRight />
          </a>
        ))}
        {!recent.length && <small>近期会话会出现在这里。</small>}
      </section>
    </aside>
  )
}
