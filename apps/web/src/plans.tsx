import { Clarification } from './coordination.tsx'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ListChecks, Plus, X, ArrowUpRight } from 'lucide-react'
import type { Plan, PlanStep } from '../../../packages/protocol/plans.ts'
import {
  targets,
  targetName,
  hostLabel,
  names,
  type Home,
  type Navigate,
  type Target,
} from './catalog.ts'
import { TeamChoice } from './start.tsx'
import { api } from './ui.tsx'
import './plans.css'

const planState = {
  draft: '待批准',
  running: '进行中',
  paused: '已暂停',
  done: '已完成',
  cancelled: '已停止',
}
const stepState = {
  pending: '待派发',
  active: '执行中',
  waiting: '待跟进',
  review: '待验收',
  decision: '待裁决',
  blocked: '待核对',
  done: '已完成',
}
const ongoing = (p: Plan) => p.state !== 'done' && p.state !== 'cancelled'
const needsMe = (p: Plan) =>
  p.state === 'draft' ||
  (p.state === 'running' &&
    p.steps.some((x) => ['decision', 'review', 'waiting', 'blocked'].includes(x.state)))
const status = (p: Plan) => (p.state === 'running' && needsMe(p) ? '待处理' : planState[p.state])
type Submit = (data: object) => void
type Line = {
  kind: PlanStep['kind']
  goal: string
  criteria: string
  dependsOn: number[]
  options: string
  target: string
}
const fresh = (): Line => ({
  kind: 'task',
  goal: '',
  criteria: '',
  dependsOn: [],
  options: '',
  target: '',
})
const refKey = (x: Pick<Target, 'nodeId' | 'workspaceId' | 'agent' | 'botId' | 'shareId'>) =>
  JSON.stringify([x.nodeId, x.workspaceId, x.agent, x.botId, x.shareId])

function Editor({
  home,
  plan,
  save,
  cancel,
  busy,
}: {
  home: Home
  plan?: Plan
  save: Submit
  cancel: () => void
  busy: boolean
}) {
  const [draftId] = useState(() => crypto.randomUUID())
  const [goal, setGoal] = useState(plan?.goal ?? '')
  const [team, setTeam] = useState(plan?.teamId ?? '')
  const choices = targets(home, team, true).filter((x) => !x.blocked && x.agent !== 'action')
  const projects = [...new Set(choices.map((x) => x.project))]
  const [project, setProject] = useState(plan?.project ?? projects[0] ?? '')
  const options = choices.filter((x) => x.project === project)
  const [lines, setLines] = useState<Line[]>(
    () =>
      plan?.steps.map((x) => ({
        kind: x.kind,
        goal: x.goal,
        criteria: x.criteria,
        dependsOn: x.dependsOn,
        options: x.options?.join('\n') ?? '',
        target: x.target ? refKey(x.target) : '',
      })) ?? [fresh()],
  )

  function update(i: number, change: Partial<Line>) {
    setLines(lines.map((x, j) => (j === i ? { ...x, ...change } : x)))
  }
  function remove(i: number) {
    setLines(
      lines
        .filter((_, j) => j !== i)
        .map((x) => ({
          ...x,
          dependsOn: x.dependsOn.filter((n) => n !== i + 1).map((n) => (n > i + 1 ? n - 1 : n)),
        })),
    )
  }
  function selectProject(value: string) {
    setProject(value)
    setLines(lines.map((x) => ({ ...x, target: '' })))
  }
  const ready =
    goal.trim() &&
    project &&
    lines.some((x) => x.kind === 'task') &&
    lines.every(
      (x) => x.goal.trim() && (x.kind === 'decision' || options.some((t) => refKey(t) === x.target)),
    )
  function submit() {
    const steps = lines.map((x) => {
      const { kind, goal, dependsOn } = x
      if (kind === 'decision')
        return {
          kind,
          goal,
          dependsOn,
          options: x.options
            .split('\n')
            .map((v) => v.trim())
            .filter(Boolean),
        }
      const { agent, nodeId, workspaceId, shareId, botId } = options.find((t) => refKey(t) === x.target)!
      return {
        kind,
        goal,
        dependsOn,
        agent,
        nodeId,
        workspaceId,
        shareId,
        botId,
        criteria: x.criteria.trim(),
      }
    })
    save({
      action: plan ? 'edit' : 'create',
      draftId,
      id: plan?.id,
      version: plan?.version,
      goal,
      teamId: team || undefined,
      project,
      steps,
    })
  }
  return (
    <>
      <div className="yk-plan-scope">
        <TeamChoice
          home={home}
          value={team}
          onChange={(v) => {
            setTeam(v)
            selectProject('')
          }}
        />
        <label>
          项目
          <select value={project} onChange={(e) => selectProject(e.target.value)}>
            <option value="">选择项目</option>
            {projects.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
      </div>
      {!projects.length && <small>当前没有可派工的项目，请检查设备在线状态和团队授权。</small>}
      <label>
        目标
        <input
          maxLength={1600}
          placeholder="例如，对比两种实现并汇总结论"
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
        />
      </label>
      {lines.map((x, i) => (
        <div className="yk-plan-card" key={i}>
          <div className="yk-plan-row">
            <b>{i + 1}</b>
            <select
              aria-label={'步骤 ' + (i + 1) + ' 类型'}
              value={x.kind}
              onChange={(e) => update(i, { kind: e.target.value as Line['kind'] })}
            >
              <option value="task">AI 任务</option>
              <option value="decision">我来裁决</option>
            </select>
            {x.kind === 'task' && (
              <select
                aria-label={'步骤 ' + (i + 1) + ' 执行者'}
                value={x.target}
                onChange={(e) => update(i, { target: e.target.value })}
              >
                <option value="">选择 AI 和目录</option>
                {options.map((t) => (
                  <option key={refKey(t)} value={refKey(t)}>
                    {targetName(t)} · {hostLabel(t)}
                  </option>
                ))}
              </select>
            )}
            {lines.length > 1 && (
              <button aria-label={'移除步骤 ' + (i + 1)} className="plain" onClick={() => remove(i)}>
                <X />
              </button>
            )}
          </div>
          <textarea
            rows={2}
            maxLength={1400}
            value={x.goal}
            placeholder={x.kind === 'task' ? '明确这一步要做什么' : '提出需要你决定的问题'}
            onChange={(e) => update(i, { goal: e.target.value })}
          />
          {x.kind === 'task' ? (
            <input
              maxLength={1200}
              placeholder="验收条件或需要的证据（可选）"
              value={x.criteria}
              onChange={(e) => update(i, { criteria: e.target.value })}
            />
          ) : (
            <textarea
              rows={2}
              placeholder="每行一个选项，留空则自行填写答案"
              value={x.options}
              onChange={(e) => update(i, { options: e.target.value })}
            />
          )}
          {lines.length > 1 && (
            <div className="yk-plan-row">
              <small>等这些步骤完成</small>
              {lines.map(
                (item, j) =>
                  i !== j && (
                    <button
                      key={j}
                      className="yk-plan-dep"
                      title={item.goal}
                      aria-pressed={x.dependsOn.includes(j + 1)}
                      onClick={() =>
                        update(i, {
                          dependsOn: x.dependsOn.includes(j + 1)
                            ? x.dependsOn.filter((n) => n !== j + 1)
                            : [...x.dependsOn, j + 1],
                        })
                      }
                    >
                      {j + 1}
                    </button>
                  ),
              )}
              {!x.dependsOn.length && <small>未选，可并行</small>}
            </div>
          )}
        </div>
      ))}
      <div className="yk-plan-row">
        <button
          className="link"
          disabled={lines.length >= 24}
          onClick={() => setLines([...lines, fresh()])}
        >
          <Plus />
          添加步骤
        </button>
        <button className="plain" onClick={cancel}>
          放弃编辑
        </button>
        <button className="primary" disabled={busy || !ready} onClick={submit}>
          保存草稿
        </button>
      </div>
      <small>
        草稿需另行批准。至少设置一个 AI 任务，交接前置任务的验收摘要和附件，包括裁决所依据的报告。
      </small>
    </>
  )
}

function Decision({
  step,
  confirm,
  busy,
}: {
  step: PlanStep
  confirm: (v: string) => void
  busy: boolean
}) {
  const [value, setValue] = useState('')
  return (
    <div className="yk-plan-row">
      {step.options?.length ? (
        <select value={value} aria-label="裁决选项" onChange={(e) => setValue(e.target.value)}>
          <option value="">选择方案</option>
          {step.options.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      ) : (
        <textarea
          maxLength={1200}
          rows={2}
          value={value}
          placeholder="填写你的决定"
          onChange={(e) => setValue(e.target.value)}
        />
      )}
      <button className="primary" disabled={!value.trim() || busy} onClick={() => confirm(value.trim())}>
        确认裁决
      </button>
    </div>
  )
}

function Progress({
  plan: p,
  home,
  go,
  send,
  busy,
  edit,
}: {
  plan: Plan
  home: Home
  go: Navigate
  send: Submit
  busy: boolean
  edit: () => void
}) {
  const [stopping, stop] = useState(false)
  const [autonomous, auto] = useState(false)
  const [budget, limit] = useState(2)
  const act = (action: string, step?: number, answer?: string) =>
    send({ id: p.id, version: p.version, action, step, answer, autonomous, budget })
  const done = p.steps.filter((s) => s.state === 'done').length
  const team = home.teams.find((t) => t.id === p.teamId)
  return (
    <>
      <div className="yk-plan-row">
        <small>
          {team?.name ?? '个人项目'} / {p.project}
        </small>
        <small>
          {status(p)} · 已完成 {done}/{p.steps.length}
        </small>
      </div>
      <h3>{p.goal}</h3>
      {p.spec?.answers.map((x, i) => (
        <p key={i}>
          {x.question} · {x.answer}
        </p>
      ))}
      {p.state === 'draft' && p.spec?.pending && (
        <Clarification
          key={p.spec.pending.id}
          question={p.spec.pending}
          busy={busy}
          answer={(answer) =>
            send({
              id: p.id,
              version: p.version,
              action: 'clarify',
              questionId: p.spec!.pending!.id,
              answer,
            })
          }
        />
      )}
      {p.core && (
        <small>
          协作核心 {p.core.slice(0, 10)} ·{' '}
          {p.autonomous ? '自主推进 · 返工预算 ' + p.budget + ' 次' : '逐步验收'}
        </small>
      )}
      <progress max={p.steps.length} value={done} />
      {p.steps.map((s, i) => {
        const missing = s.dependsOn.filter((n) => p.steps[n - 1].state !== 'done')
        const label =
          p.state === 'cancelled' && s.state !== 'done'
            ? '已停止跟进'
            : s.state === 'pending' && missing.length
              ? '等待 ' + missing.join('、')
              : stepState[s.state]
        return (
          <div key={i} className="yk-plan-card" data-step={s.state}>
            <div className="yk-plan-row">
              <b>
                {i + 1} ·{' '}
                {s.target
                  ? s.target.botId
                    ? names[s.target.agent] + ' · ' + s.target.label
                    : s.target.label.replace(s.target.agent, names[s.target.agent])
                  : '由我裁决'}
              </b>
              <em>{label}</em>
            </div>
            <p>{s.goal}</p>
            {s.autoAccepted && <small>已由独立会话复核通过</small>}
            {!!s.reworks && <small>已自动返工 {s.reworks} 次</small>}
            {s.criteria && <small>验收条件 · {s.criteria}</small>}
            {!!s.dependsOn.length && <small>直接依赖 · 第 {s.dependsOn.join('、')} 步</small>}
            {s.answer && <p>我的决定 · {s.answer}</p>}
            {!!s.options?.length && !s.answer && <small>选项 · {s.options.join(' / ')}</small>}
            {s.state === 'decision' && p.state === 'running' && (
              <Decision step={s} busy={busy} confirm={(value) => act('answer', i + 1, value)} />
            )}
            {s.note && <small className="yk-plan-note">{s.note}</small>}
            {s.summary && (
              <details>
                <summary>
                  查看结果{s.evidence?.length ? ' · ' + s.evidence.length + ' 份验收附件' : ''}
                </summary>
                <p>{s.summary}</p>
                {s.evidence?.map((f) => (
                  <small key={f.id}>
                    {f.name} · SHA-256 {f.sha256}
                  </small>
                ))}
              </details>
            )}
            {(s.taskId || s.state === 'blocked') && (
              <div className="yk-plan-row">
                {s.taskId && (
                  <button className="link" onClick={() => go(s.taskId!)}>
                    {s.state === 'review' ? '去验收' : '打开任务'}
                    <ArrowUpRight />
                  </button>
                )}
                {s.state === 'blocked' && p.state === 'running' && (
                  <button disabled={busy} onClick={() => act('recheck', i + 1)}>
                    {s.taskId ? '重新核对原任务' : '核对并派发'}
                  </button>
                )}
              </div>
            )}
          </div>
        )
      })}
      {ongoing(p) && (
        <>
          {p.state === 'draft' && (
            <div className="yk-plan-card">
              <label className="yk-plan-row" style={{ display: 'flex' }}>
                <input type="checkbox" checked={autonomous} onChange={(e) => auto(e.target.checked)} />
                自主推进中间步骤
              </label>
              {autonomous && (
                <>
                  <label className="yk-plan-row" style={{ display: 'flex' }}>
                    最多自动返工
                    <input
                      type="number"
                      min={0}
                      max={6}
                      value={budget}
                      onChange={(e) => limit(+e.target.value)}
                    />
                    次
                  </label>
                  <small>
                    使用本人设备的独立会话核对验收条件。未填条件、证据无法读取、需要裁决时交给你。终稿由你验收。
                  </small>
                </>
              )}
            </div>
          )}
          <div className="yk-plan-actions">
            <small>
              {p.state === 'draft'
                ? '批准后，独立步骤将同时派发。后续任务会收到前置任务的验收摘要和附件，包括裁决依据。' +
                  (team ? '团队成员可见派出的任务和附件。' : '')
                : '暂停或停止计划不会中断已派出的任务。'}
            </small>
            <div className="yk-plan-row">
              {stopping ? (
                <>
                  <button onClick={() => stop(false)}>返回</button>
                  <button disabled={busy} onClick={() => act('cancel')}>
                    {p.state === 'draft' ? '确认放弃草稿' : '确认停止后续派工'}
                  </button>
                </>
              ) : (
                <>
                  <button className="plain" disabled={busy} onClick={() => stop(true)}>
                    {p.state === 'draft' ? '放弃草稿' : '停止计划'}
                  </button>
                  {p.state === 'draft' ? (
                    <>
                      <button disabled={busy} onClick={edit}>
                        编辑
                      </button>
                      <button
                        className="primary"
                        disabled={busy || !!p.spec?.pending}
                        onClick={() => act('approve')}
                      >
                        批准并启动
                      </button>
                    </>
                  ) : p.state === 'running' ? (
                    <button disabled={busy} onClick={() => act('pause')}>
                      暂停后续派工
                    </button>
                  ) : (
                    <button className="primary" disabled={busy} onClick={() => act('resume')}>
                      继续计划
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </>
  )
}

export function Plans({ home, go }: { home: Home; go: Navigate }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [items, setItems] = useState<Plan[]>([])
  const [open, show] = useState(false)
  const [selected, select] = useState('')
  const [editor, edit] = useState<Plan | 'new'>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [refresh, reload] = useState(0)
  useEffect(() => {
    let live = true
    api<Plan[]>('/plans').then(
      (rows) => {
        if (live) setItems(rows)
      },
      (err) => {
        if (live) setError(err.message)
      },
    )
    return () => {
      live = false
    }
  }, [home, open, refresh])
  useEffect(() => {
    if (!open) return
    const modal = ref.current!
    modal.showModal()
    return () => modal.close()
  }, [open])
  const plans = items
    .filter((p) => p.owner === home.owner && (!p.teamId || home.teams.some((t) => t.id === p.teamId)))
    .sort((a, b) => Number(needsMe(b)) - Number(needsMe(a)) || Number(ongoing(b)) - Number(ongoing(a)))
  const current = plans.find((x) => x.id === selected) ?? plans[0]
  const count = plans.filter(needsMe).length
  async function send(data: object) {
    setBusy(true)
    setError('')
    try {
      const result = await api<{ id: string }>('/plans', data)
      select(result.id)
      edit(undefined)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
      reload((n) => n + 1)
    }
  }
  const close = () => show(false)
  return (
    <>
      <button
        className="plain"
        onClick={() => {
          setError('')
          show(true)
        }}
      >
        <ListChecks />
        计划{count > 0 && <em>{count}</em>}
      </button>
      {open &&
        createPortal(
          <dialog
            className="yk-plans"
            aria-label="目标计划"
            ref={ref}
            onCancel={close}
            onClick={(e) => {
              if (e.target === ref.current) close()
            }}
          >
            <div className="yk-plan-row yk-plan-head">
              <ListChecks />
              <h2>{editor ? (editor === 'new' ? '新建计划' : '编辑草稿') : '目标计划'}</h2>
              {!editor && (
                <button
                  className="link"
                  onClick={() => {
                    setError('')
                    edit('new')
                  }}
                >
                  <Plus />
                  新建计划
                </button>
              )}
              <button className="plain" aria-label="关闭计划" onClick={close}>
                <X />
              </button>
            </div>
            {error && (
              <p className="yk-plan-note" role="alert">
                {error}
              </p>
            )}
            <div className="yk-plan-body">
              {editor ? (
                <Editor
                  home={home}
                  plan={editor === 'new' ? undefined : editor}
                  save={send}
                  busy={busy}
                  cancel={() => {
                    setError('')
                    edit(undefined)
                  }}
                />
              ) : current ? (
                <>
                  <select
                    aria-label="查看计划"
                    value={current.id}
                    onChange={(e) => {
                      setError('')
                      select(e.target.value)
                    }}
                  >
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>
                        {status(p)} · {p.project} · {p.goal.slice(0, 80)}
                      </option>
                    ))}
                  </select>
                  <Progress
                    key={current.id}
                    plan={current}
                    home={home}
                    busy={busy}
                    go={(task) => {
                      close()
                      go(task)
                    }}
                    send={send}
                    edit={() => edit(current)}
                  />
                </>
              ) : (
                <>
                  <h3>让大主管先拟一份计划</h3>
                  <p>
                    在总聊告诉大主管要做什么，或手动新建计划。批准后按步骤派工，需要你裁决时会回到这里等你。
                  </p>
                  <small>
                    例如，请为这个项目拟一份计划，让两位 AI 并行排查问题，等我确认优先级后再汇总。
                  </small>
                </>
              )}
            </div>
          </dialog>,
          document.body,
        )}
    </>
  )
}
