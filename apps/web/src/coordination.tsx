import { useState, useEffect } from 'react'
import {
  FlaskConical,
  GitBranch,
  BookOpenCheck,
  ArrowRight,
  HelpCircle,
  X,
  FilePlus,
  Globe,
  Check,
} from 'lucide-react'
import type { LabView, ModelTarget, Research } from '../../../packages/protocol/coordination.ts'
import type { Question } from '../../../packages/coordination-core/types.ts'
import { type Home, names } from './catalog.ts'
import { api } from './ui.tsx'
import './coordination.css'

type Props = { home: Home }
export function Clarification({
  question,
  busy,
  answer,
}: {
  question: Question
  busy: boolean
  answer: (text: string) => void
}) {
  const [value, set] = useState('')
  return (
    <section className="yk-question">
      <header>
        <HelpCircle /> <strong>先确认目标</strong>
      </header>
      <p>{question.text}</p>
      <div>
        {question.options.map((option, i) => (
          <button type="button" key={option} disabled={busy} onClick={() => answer(option)}>
            {option}
            {!i && <em>推荐</em>}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          answer(value)
        }}
      >
        <input
          maxLength={1200}
          aria-label="补充目标"
          value={value}
          onChange={(e) => set(e.target.value)}
          placeholder="也可以直接写出你的要求"
        />
        <button className="primary" disabled={busy || !value.trim()}>
          继续
          <ArrowRight />
        </button>
      </form>
    </section>
  )
}
function choices(home: Home) {
  return home.devices
    .filter((d) => d.enabled && d.consult && !d.paused)
    .flatMap((d) =>
      d.runtimes
        .filter((r) => !r.blocked)
        .map((r) => ({
          label: names[r.kind] + ' · ' + d.name + (d.online ? '' : '（离线）'),
          value: JSON.stringify({
            nodeId: d.id,
            agent: r.kind,
            version: d.version,
          } satisfies ModelTarget),
        })),
    )
}
function Picker({
  items,
  value,
  set,
  label,
}: {
  items: ReturnType<typeof choices>
  value: string
  set: (v: string) => void
  label: string
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => set(e.target.value)}>
        <option value="">选择设备和客户端</option>
        {items.map((x) => (
          <option key={x.value} value={x.value}>
            {x.label}
          </option>
        ))}
      </select>
    </label>
  )
}
function usePage<T>(path: string, home: Home) {
  const [data, set] = useState<T>()
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const [tick, reload] = useState(0)
  useEffect(() => {
    let live = true
    void api<T>(path).then(
      (d) => {
        if (live) set(d)
      },
      (e) => {
        if (live) warn(e.message)
      },
    )
    return () => {
      live = false
    }
  }, [home, path, tick])
  async function send(a: object) {
    lock(true)
    warn('')
    try {
      const result = await api<{ question?: Question; id?: string }>(path, a)
      reload((n) => n + 1)
      return result
    } catch (e) {
      warn((e as Error).message)
    } finally {
      lock(false)
    }
  }
  return { data, busy, error, send, warn }
}
const when = (n: number) => new Date(n).toLocaleString('zh-CN', { hour12: false })
const short = (id: string) => id.slice(0, 10)

export function Evolution({ home }: Props) {
  const { data, busy, error, send } = usePage<LabView>('/evolution', home)
  const [selection, select] = useState<string>()
  const [daily, day] = useState<number>(),
    [attempts, count] = useState<number>()
  const [goal, edit] = useState('')
  if (!data) return <main className="yk-lab">{error || '正在加载进化记录…'}</main>
  const { settings: s, versions, samples, runs, factory } = data
  const options = choices(home)
  const value =
    selection ??
    (s.target
      ? JSON.stringify(s.target)
      : (options.find((x) => x.label.startsWith('Codex'))?.value ?? options[0]?.value ?? ''))
  const valid = options.some((x) => x.value === value)
  const active = versions.find((x) => x.id === s.active)!
  const running = runs.some((x) => ['running', 'queued'].includes(x.state))
  const configure = (enabled: boolean) =>
    send({
      action: 'configure',
      enabled,
      target: enabled ? JSON.parse(value) : undefined,
      daily: daily ?? s.daily,
      attempts: attempts ?? s.attempts,
    })
  return (
    <main className="yk-lab">
      <div>
        <section className="yk-lab-hero">
          <header>
            <FlaskConical />
            <h2>自进化</h2>
            <button
              className="yk-toggle"
              role="switch"
              aria-checked={s.enabled}
              aria-label="自进化"
              disabled={busy || (!s.enabled && !valid)}
              onClick={() => configure(!s.enabled)}
            >
              <span />
              {s.enabled ? '已开启' : '已关闭'}
            </button>
          </header>
          <p>
            {s.enabled
              ? '最近 10 个计划中，同一问题出现两次就自动实验。新版本由你决定是否发布。'
              : '关闭时不分析新任务，不运行实验。已发布的协作核心和普通协作照常使用。'}
          </p>
          <div className="yk-lab-grid">
            <Picker label="实验智能体" items={options} value={value} set={select} />
            <label>
              每日自动实验上限
              <input
                type="number"
                min={1}
                max={10}
                value={daily ?? s.daily}
                onChange={(e) => day(+e.target.value)}
              />
            </label>
            <label>
              每轮最多候选
              <input
                type="number"
                min={1}
                max={3}
                value={attempts ?? s.attempts}
                onChange={(e) => count(+e.target.value)}
              />
            </label>
          </div>
          {!valid && <small>请先连接已升级的个人助手，再选择实验智能体。</small>}
          {s.enabled && (
            <div className="yk-line">
              <button disabled={!valid || busy || running} onClick={() => configure(true)}>
                保存设置
              </button>
              <small>关闭开关会立即取消排队和进行中的实验。</small>
            </div>
          )}
        </section>
        {error && <p role="alert">{error}</p>}
        <section>
          <header>
            <GitBranch />
            <h3>当前协作核心</h3>
            <em>{active.id === factory ? '出厂版' : short(active.id)}</em>
          </header>
          <div className="yk-line">
            {['目标澄清', '计划调度', '独立复核', '证据排序'].map((x) => (
              <em key={x}>{x}</em>
            ))}
          </div>
          <small>
            核心模块 · {active.modules.join(' / ')} · 新任务使用当前版本，已有任务保持启动版本
          </small>
          <details>
            <summary>版本历史 · {versions.length}</summary>
            {versions.map((v) => (
              <div className="yk-line" key={v.id}>
                <code>{short(v.id)}</code>
                <small>
                  {v.parent ? '继承自 ' + short(v.parent) + ' · ' + when(v.published!) : '出厂版'}
                </small>
                {v.id !== active.id ? (
                  <button
                    disabled={busy}
                    onClick={() => send({ action: 'rollback', id: v.id, current: active.id })}
                  >
                    切换到此版
                  </button>
                ) : (
                  <em>使用中</em>
                )}
              </div>
            ))}
          </details>
        </section>
        <section>
          <h3>协作观察</h3>
          {samples.length > 0 && (
            <div className="yk-line">
              <em>最近 {samples.length} 项计划</em>
              <em>
                完成 {Math.round((samples.filter((x) => x.completed).length * 100) / samples.length)}%
              </em>
              <em>
                一次通过{' '}
                {Math.round(
                  (samples.filter((x) => x.completed && !x.revisions).length * 100) / samples.length,
                )}
                %
              </em>
              <em>返工 {samples.reduce((n, x) => n + x.revisions, 0)} 次</em>
            </div>
          )}
          {!samples.length ? (
            <small>开启后，已完成和已停止的计划将在这里留下记录。</small>
          ) : (
            samples.map((x) => (
              <div className="yk-line" key={x.id}>
                <code>{short(x.id)}</code>
                {x.taskId && <a href={'#' + x.taskId}>查看来源</a>}
                <span>{x.issues.join(' · ') || '未发现重复问题'}</span>
                <small>
                  {x.completed ? '完成' : '停止'} · 介入 {x.interventions} 次 · 返工 {x.revisions} 次 ·{' '}
                  {Math.round(x.elapsed / 1000)} 秒 · {x.tokens ?? '—'} tokens
                </small>
              </div>
            ))
          )}
        </section>
        <section>
          <header>
            <h3>进化实验</h3>
            <small>{runs.length} 轮</small>
          </header>
          {s.enabled && (
            <form
              className="yk-line"
              onSubmit={async (e) => {
                e.preventDefault()
                if (await send({ action: 'start', goal })) edit('')
              }}
            >
              <input
                required
                maxLength={1000}
                aria-label="改进目标"
                placeholder="例如，优先核对最新的一手资料"
                value={goal}
                onChange={(e) => edit(e.target.value)}
              />
              <button className="primary" disabled={busy || running || !goal.trim()}>
                启动实验
              </button>
            </form>
          )}
          {!runs.length && <small>暂无实验。每轮保留假设、源码差异和真实对照报告。</small>}
          {runs.map((r) => (
            <details key={r.id} open={r.state === 'ready' || r.state === 'running'}>
              <summary>
                {r.goal} · {r.stage}
              </summary>
              <small>
                {r.automatic ? '自动' : '手动'} · {when(r.started)} · 父版本 {short(r.parent)} · 样本{' '}
                {r.samples.map(short).join('、') || '内置案例'}
              </small>
              {r.candidates.map((c, i) => (
                <article key={i}>
                  <strong>
                    候选 {i + 1} · {short(c.id)}
                  </strong>
                  <p>{c.hypothesis}</p>
                  {c.checks?.map((x, j) => (
                    <small key={j}>{x}</small>
                  ))}
                  {c.reason && <p className="yk-problem">{c.reason}</p>}
                  {c.change && (
                    <details>
                      <summary>源码差异 · 回放 {c.replay ?? 0} 条记录</summary>
                      <pre>{c.change}</pre>
                    </details>
                  )}
                  {c.baseline && (
                    <div className="yk-comparison">
                      {[c.baseline, c.result].map(
                        (m, j) =>
                          m && (
                            <div key={j}>
                              <b>
                                {j ? '候选版' : '当前版'} · {m.score}/4
                              </b>
                              <small>
                                {m.calls} 次调用 · {(m.elapsed / 1000).toFixed(1)} 秒 · {m.tokens ?? '—'}{' '}
                                tokens
                              </small>
                              <p>{m.report}</p>
                            </div>
                          ),
                      )}
                    </div>
                  )}
                  {r.state === 'ready' && c.state === 'ready' && (
                    <div className="yk-line">
                      <button
                        className="primary"
                        disabled={!s.enabled || r.parent !== s.active || busy}
                        onClick={() => send({ action: 'publish', id: r.id, candidate: c.id })}
                      >
                        批准发布
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => send({ action: 'reject', id: r.id, candidate: c.id })}
                      >
                        拒绝
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </details>
          ))}
        </section>
      </div>
    </main>
  )
}

export function ResearchPage({ home }: Props) {
  const { data, busy, error, send, warn } = usePage<Research[]>('/research', home)
  const [goal, setGoal] = useState(''),
    [web, setWeb] = useState(''),
    [text, setText] = useState('')
  const [first, setFirst] = useState<string>(),
    [second, setSecond] = useState<string>()
  const [question, setQuestion] = useState<Question>()
  const [answers, answer] = useState<string[]>([])
  const [dir, setDir] = useState(''),
    [path, setPath] = useState('')
  const [files, setFiles] = useState<
    { title: string; origin: string; text: string; primary: boolean }[]
  >([])
  const options = choices(home)
  const a = first ?? options.find((x) => x.label.startsWith('Codex'))?.value ?? options[0]?.value ?? '',
    b = second ?? options.find((x) => x.value !== a)?.value ?? a
  const folders = home.devices.flatMap((d) =>
    d.enabled && d.online
      ? d.workspaces
          .filter((w) => !w.missing)
          .map((w) => ({
            label: d.name + ' / ' + w.alias,
            key: JSON.stringify({ nodeId: d.id, workspaceId: w.id }),
          }))
      : [],
  )
  async function add() {
    try {
      const result = await api<{ path: string; base: string; text: string }>('/review-source', {
        ...JSON.parse(dir),
        path,
      })
      setFiles((xs) => [
        ...xs,
        {
          title: result.path,
          origin: result.path + ' @ ' + result.base,
          text: result.text,
          primary: true,
        },
      ])
      setPath('')
      warn('')
    } catch (e) {
      warn((e as Error).message)
    }
  }
  async function start() {
    const sources = [...files]
    if (text.trim()) sources.push({ title: '用户提供的材料', origin: '内部材料', primary: true, text })
    const result = await send({
      action: 'start',
      goal,
      publicQuery: web,
      answers,
      agents: [JSON.parse(a), JSON.parse(b)],
      sources,
    })
    if (result?.question) setQuestion(result.question)
    else if (result) {
      setGoal('')
      answer([])
      setWeb('')
      setFiles([])
      setText('')
      setQuestion(undefined)
    }
  }
  return (
    <main className="yk-lab">
      <div>
        <section className="yk-lab-hero">
          <header>
            <BookOpenCheck />
            <h2>多方调研</h2>
          </header>
          <p>两位调查者独立取证，再交叉复核。你可以为同一客户端分配两个独立会话。</p>
          <label>
            决策问题
            <textarea
              value={goal}
              maxLength={1600}
              rows={2}
              onChange={(e) => {
                setGoal(e.target.value)
                answer([])
                setQuestion(undefined)
              }}
              placeholder="例如，如何从 Codex 原会话发起联审并取回报告？"
            />
          </label>
          {answers.map((x, i) => (
            <small key={i}>已确认 · {x}</small>
          ))}
          {question && (
            <Clarification
              question={question}
              busy={busy}
              answer={(x) => {
                answer((xs) => [...xs, x])
                setQuestion(undefined)
              }}
            />
          )}
          <div className="yk-comparison">
            <Picker label="资料调查" items={options} value={a} set={setFirst} />
            <Picker label="独立复核" items={options} value={b} set={setSecond} />
          </div>
          <label>
            内部材料
            <textarea
              value={text}
              rows={3}
              onChange={(e) => setText(e.target.value)}
              placeholder="粘贴需求、文档或测试记录"
            />
          </label>
          {!!folders.length && (
            <div className="yk-line">
              <select aria-label="项目目录" value={dir} onChange={(e) => setDir(e.target.value)}>
                <option value="">选择 Git 目录</option>
                {folders.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.label}
                  </option>
                ))}
              </select>
              <input
                aria-label="项目文件"
                placeholder="文件相对路径"
                value={path}
                onChange={(e) => setPath(e.target.value)}
              />
              <button disabled={!dir || !path.trim()} onClick={add}>
                <FilePlus />
                加入材料
              </button>
            </div>
          )}
          {files.map((f, i) => (
            <div className="yk-line" key={i}>
              {f.title}
              <button aria-label="移除" onClick={() => setFiles(files.filter((_, j) => i !== j))}>
                <X />
              </button>
            </div>
          ))}
          <label>
            公开检索问题（可选）
            <input
              value={web}
              maxLength={500}
              onChange={(e) => setWeb(e.target.value)}
              placeholder="仅此处内容用于联网检索，首位调查者需选择 Codex"
            />
          </label>
          <div className="yk-line">
            <button
              className="primary"
              disabled={
                busy ||
                !!question ||
                !goal.trim() ||
                !a ||
                !b ||
                (!web.trim() && !text.trim() && !files.length)
              }
              onClick={start}
            >
              {web.trim() ? <Globe /> : <ArrowRight />}批准并开始调研
            </button>
            <small>{!a ? '请先连接新版助手' : '资料与报告仅在你的账号下保存'}</small>
          </div>
          {error && <p role="alert">{error}</p>}
        </section>
        {data?.map((r) => (
          <section key={r.id}>
            <header>
              <h3>{r.goal}</h3>
              <em>{r.stage}</em>
            </header>
            <small>
              {when(r.created)} · 核心 {short(r.core)} · {r.calls} 次调用 · {r.tokens ?? '—'} tokens
            </small>
            {r.error && <p className="yk-problem">{r.error}</p>}
            {r.report && <p>{r.report}</p>}
            {r.opinions.map((o, i) => (
              <details key={i}>
                <summary>{i < 2 ? ['独立调查', '反方核查'][i] : '定向补查 ' + (i - 1)}</summary>
                <p>{o}</p>
              </details>
            ))}
            {r.sources.map((x, i) => (
              <details key={i}>
                <summary>
                  [{i + 1}] {x.title}
                </summary>
                {/^https?:\/\//.test(x.origin) ? (
                  <a href={x.origin} rel="noreferrer" target="_blank">
                    {x.origin}
                  </a>
                ) : (
                  x.origin
                )}
                <small>
                  {x.date} · 采集于 {when(x.collected)} · SHA-256 {x.sha256}
                </small>
                <pre>{x.text}</pre>
              </details>
            ))}
            {r.state === 'running' && (
              <button onClick={() => send({ action: 'cancel', id: r.id })}>停止调研</button>
            )}
            {r.state === 'review' && (
              <button
                className="primary"
                disabled={busy}
                onClick={() => send({ action: 'accept', id: r.id })}
              >
                <Check />
                确认验收
              </button>
            )}
          </section>
        ))}
      </div>
    </main>
  )
}
