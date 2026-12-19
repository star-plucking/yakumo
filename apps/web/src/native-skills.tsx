import { useState } from 'react'
import {
  Blocks,
  Check,
  CircuitBoard,
  FileSpreadsheet,
  FileText,
  Presentation,
  RefreshCw,
  Search,
  ChevronDown,
} from 'lucide-react'
import { type NativeSkill } from '../../../packages/protocol/index.ts'
import { type Home, type Target, targets, targetKey, targetName, hostLabel } from './catalog.ts'
import { api } from './ui.tsx'

export type Picks = Record<string, string[]>
const sources = { user: '个人', plugin: '插件', system: '系统', project: '项目' }
function symbol(x: NativeSkill) {
  const k = x.name.toLowerCase()
  if (k === 'easyeda-api') return <CircuitBoard />
  if (k.startsWith('spreadsheets:')) return <FileSpreadsheet />
  if (k.startsWith('documents:')) return <FileText />
  if (k.startsWith('presentations:')) return <Presentation />
  return <Blocks />
}
const priority = [
  'easyeda-api',
  'documents:documents',
  'spreadsheets:Spreadsheets',
  'spreadsheets:excel-live-control',
  'presentations:Presentations',
  'pdf:pdf',
]
function order(s: NativeSkill) {
  const i = priority.indexOf(s.name)
  return i < 0 ? priority.length : i
}
function ordered(items: NativeSkill[], q = '') {
  return items
    .filter((sk) =>
      (sk.label + ' ' + sk.name + ' ' + sources[sk.source])
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
    )
    .sort((a, b) => order(a) - order(b) || a.label.localeCompare(b.label, 'zh-CN'))
}
export function nativeTarget(t: Target, picks: Picks) {
  const { nativeSkills, ...item } = t
  return { ...item, nativeSkillIds: picks[targetKey(t)] }
}

export function NativePicker({
  options,
  value,
  change,
  mode,
}: {
  options: Target[]
  value: Picks
  change: (x: Picks) => void
  mode: 'review' | 'task' | 'chat'
}) {
  const [key, choose] = useState('')
  const available = options.filter((x) => x.nativeSkills?.length)
  if (!available.length) return null
  const x = available.find((v) => targetKey(v) === key) ?? available[0]
  return (
    <section className="native-picker">
      <div className="native-heading">
        <Blocks />
        <strong>原生技能</strong>
        <small>随智能体加载</small>
        <a href="#skills" target="_blank" rel="noopener">
          技能库
        </a>
      </div>
      {available.length > 1 && (
        <select
          aria-label="使用技能的智能体"
          value={targetKey(x)}
          onChange={(e) => choose(e.target.value)}
        >
          {available.map((a) => (
            <option value={targetKey(a)} key={targetKey(a)}>
              {targetName(a)} · {hostLabel(a)}
              {value[targetKey(a)]?.length ? ' · 已选 ' + value[targetKey(a)].length : ''}
            </option>
          ))}
        </select>
      )}
      <NativeOptions
        key={targetKey(x)}
        items={x.nativeSkills!}
        value={value[targetKey(x)] ?? []}
        change={(v) => change({ ...value, [targetKey(x)]: v })}
      />
      <small>
        {mode === 'review'
          ? '评审仅读取技能说明，不能运行本机工具。'
          : mode === 'chat'
            ? '用于第一条消息。未授权执行时只参考技能说明。'
            : '从执行机加载。其他客户端的技能按本机 SKILL.md 使用。'}
      </small>
    </section>
  )
}
export function NativeOptions({
  items,
  value,
  change,
}: {
  items: NativeSkill[]
  value: string[]
  change: (v: string[]) => void
}) {
  const [open, show] = useState(false),
    [q, search] = useState('')
  const list = ordered(items, open ? q : '')
  const visible = open ? list : list.filter((x, i) => i < 3 || value.includes(x.id))
  return (
    <div className="native-options">
      {open && (
        <input
          type="search"
          aria-label="查找本机技能"
          placeholder="查找原生技能"
          value={q}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault()
          }}
        />
      )}
      <div className={'native-choices' + (open ? ' expanded' : '')}>
        {visible.map((x) => {
          const on = value.includes(x.id)
          const same = items.some((s) => s.id !== x.id && s.name === x.name)
          return (
            <button
              key={x.id}
              type="button"
              aria-pressed={on}
              title={x.name + ' · ' + sources[x.source]}
              onClick={() => change(on ? value.filter((id) => id !== x.id) : [...value, x.id])}
            >
              {on ? <Check /> : symbol(x)}
              {x.label}
              {same ? ' · ' + sources[x.source] : ''}
            </button>
          )
        })}
        {!visible.length && <small>没有匹配的技能</small>}
      </div>
      {items.length > 3 && (
        <button type="button" className="link native-toggle" onClick={() => show(!open)}>
          <ChevronDown />
          {open ? '收起' : '全部 ' + items.length + ' 项'}
        </button>
      )}
      {value.some((id) => !items.some((x) => x.id === id)) && (
        <button type="button" className="link danger" onClick={() => change([])}>
          技能已更新，清空重选
        </button>
      )}
    </div>
  )
}

export function NativeLibrary({ home }: { home: Home }) {
  const [team, setTeam] = useState(''),
    [key, choose] = useState(''),
    [query, search] = useState('')
  const [busy, working] = useState(false),
    [msg, note] = useState('')
  const list = targets(home, team).filter((x) => x.agent !== 'action')
  const current = list.find((x) => targetKey(x) === key) ?? list[0]
  const local = home.devices.find((d) => d.id === current?.nodeId)
  const available = ordered(current?.nativeSkills ?? [], query)
  async function refresh() {
    if (!local) return
    working(true)
    note('')
    try {
      await api('/devices/' + local.id + '/skills', {})
      note('已重新读取 ' + local.name + ' 的原生技能')
    } catch (e) {
      note((e as Error).message)
    } finally {
      working(false)
    }
  }
  return (
    <section className="native-library">
      <p>
        电脑上线时自动读取，之后每 3 分钟刷新。团队成员可查看并选用已共享智能体的技能，执行权限单独管理。
      </p>
      <div className="scope-row">
        <label>
          协作范围
          <select
            value={team}
            onChange={(e) => {
              setTeam(e.target.value)
              choose('')
              note('')
            }}
          >
            <option value="">我的电脑</option>
            {home.teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          项目、主机与智能体
          <select
            value={current ? targetKey(current) : ''}
            onChange={(e) => {
              choose(e.target.value)
              note('')
            }}
          >
            {!list.length && <option>暂无在线智能体</option>}
            {list.map((t) => (
              <option key={targetKey(t)} value={targetKey(t)}>
                {t.project} · {hostLabel(t)} · {targetName(t)}
                {t.blocked ? ' · ' + t.blocked : ''}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="skill-filters">
        <div className="find-room">
          <Search />
          <input
            placeholder="查找 EasyEDA、Word、Excel…"
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        {local && (
          <button
            type="button"
            disabled={busy || !local.online || !local.chatPermissions}
            onClick={refresh}
          >
            <RefreshCw />
            {busy ? '刷新中' : '刷新本机技能'}
          </button>
        )}
      </div>
      {local?.nativeError ? <p role="alert">{local.nativeError}</p> : msg && <p role="status">{msg}</p>}
      {current && (
        <h3>
          {targetName(current)} · {available.length} 项
        </h3>
      )}
      {current && !current.chatPermissions && <p>这台电脑的助手需要更新，才能上报原生技能。</p>}
      {!available.length && current?.chatPermissions && (
        <p>{query ? '没有匹配的技能。' : '暂未发现 SKILL.md，请在对应电脑安装后刷新。'}</p>
      )}
      <div className="native-library-grid">
        {available.map((x) => (
          <div key={x.id}>
            <span className="native-symbol">{symbol(x)}</span>
            <div>
              <strong>{x.label}</strong>
              <small>
                {x.name} · {sources[x.source]}
              </small>
              <small>
                {x.provider === 'codex' && current?.agent === 'codex'
                  ? 'Codex 原生调用'
                  : '本机 SKILL.md'}{' '}
                · {x.id.slice(0, 8)}
              </small>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
