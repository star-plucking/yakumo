import { RecentAgents } from './invitations.tsx'
import brand from '../../../packages/protocol/brand.json' with { type: 'json' }
import { useState } from 'react'
import { UserPlus, X, Play, Route, Copy, Check } from 'lucide-react'
import { agents, type Task } from '../../../packages/protocol/index.ts'
import {
  targets,
  targetName,
  hostLabel,
  sameTarget,
  targetKey,
  type Act,
  type Home,
  type Target,
} from './catalog.ts'
import { SplitTask, ChatFork } from './forks.tsx'
type Mode = 'delegate_team' | 'handoff' | 'invite' | 'run_action'
export function RoomControls({
  home,
  task,
  act,
  invite,
}: {
  home: Home
  task: Task
  act: Act
  invite: (p: object) => Promise<string>
}) {
  const [mode, setMode] = useState<Mode>()
  const [selection, setSelection] = useState('')
  const [input, setInput] = useState('')
  const [code, setCode] = useState('')
  const [copied, markCopied] = useState(false)
  const owner = task.owner === home.owner
  const [error, setError] = useState('')
  const [busy, lock] = useState(false)
  const lead = task.members[0]
  const [job, setJob] = useState('')
  const options = targets(home, task.teamId, !task.discussion).filter(
    (x) => x.project === task.project && !x.blocked,
  )
  const list: Target[] =
    mode === 'invite'
      ? home.devices
          .filter((d) => d.enabled)
          .flatMap((d) =>
            d.workspaces
              .filter(
                (w) =>
                  !w.missing &&
                  (task.teamId
                    ? w.project.toLowerCase() === task.project.toLowerCase() ||
                      home.teams
                        .find((t) => t.id === task.teamId)
                        ?.targets.some(
                          (x) =>
                            x.owner === home.owner &&
                            x.nodeId === d.id &&
                            x.workspaceId === w.id &&
                            x.project === task.project,
                        )
                    : w.project === task.project),
              )
              .flatMap((w) =>
                agents.map((agent) => ({
                  agent,
                  shareId: undefined,
                  owner: home.owner,
                  project: w.project,
                  nodeId: d.id,
                  workspaceId: w.id,
                  nodeName: d.name,
                  alias: w.alias,
                  base: w.base,
                  dirty: w.dirty,
                  lastAgent: w.lastAgent,
                  activeTask: w.activeTask,
                  version: '',
                  actionId: '',
                })),
              ),
          )
      : options.filter((x) =>
          mode === 'run_action'
            ? x.agent === 'action'
            : x.agent !== 'action' && (!lead || !sameTarget(x, lead) || lead.binding === 'retired'),
        )
  const key = targetKey
  const parent = lead && options.find((x) => sameTarget(x, lead))
  const chosen = selection ? list.find((x) => key(x) === selection) : list[0]
  const instruction =
    '请用 ' +
    brand.name +
    ' 的 join_task 加入房间，邀请码为 ' +
    code +
    '。用返回的连接信息调用 read_inbox 读取消息，先在这里告诉我讨论进度，等我确认再向房间发言。'
  function open(mode: Mode) {
    markCopied(false)
    setSelection('')
    setCode('')
    setInput('')
    setError('')
    setJob('')
    setMode(mode)
  }
  async function submit(chosen: Target | undefined) {
    if (!chosen) return
    lock(true)
    try {
      if (mode === 'invite') setCode(await invite(chosen))
      else if (
        await act({
          ...chosen,
          action: mode === 'delegate_team' && !task.teamId ? 'delegate' : mode,
          goal: job,
          inputs: input ? [input] : [],
        })
      )
        setMode(undefined)
      else setError('操作未完成，请检查任务状态和执行机。')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      lock(false)
    }
  }
  const title = {
    delegate_team: task.teamId ? '派给团队成员' : '派给其他角色',
    handoff: '改派主控',
    invite: '邀请已有会话',
    run_action: '运行登记动作',
  }
  if (task.awaitingFirstMessage && !task.discussion) return null
  return (
    <div className="controls">
      {!task.discussion && owner && (
        <button className="plain" onClick={() => open('handoff')}>
          <Route />
          改派主控
        </button>
      )}
      {task.discussion && task.owner === home.owner && (
        <ChatFork sources={options.filter((x) => !!x.canFork)} act={act} />
      )}
      <button className="plain" onClick={() => open('invite')}>
        <UserPlus /> 邀请会话
      </button>
      {owner && !task.discussion && !lead.binding && parent?.canFork && (
        <SplitTask task={task} act={act} git={!!parent.base} />
      )}
      {owner && !task.discussion && !lead.binding && lead.agent !== 'action' && (
        <button className="plain" onClick={() => open('delegate_team')}>
          <UserPlus />
          {title.delegate_team}
        </button>
      )}
      {!task.teamId && !task.discussion && options.some((x) => x.agent === 'action') && (
        <button className="plain" onClick={() => open('run_action')}>
          <Play />
          运行动作
        </button>
      )}
      {mode && (
        <div className="modal">
          <div role="dialog" aria-label={title[mode]}>
            <header>
              <h2>{title[mode]}</h2>
              <button className="plain" aria-label="关闭" onClick={() => setMode(undefined)}>
                <X />
              </button>
            </header>
            <p>
              {mode === 'delegate_team'
                ? '从本项目选择协作者。提交的结果会返回给主控。'
                : mode === 'handoff'
                  ? '将结束原主控的托管会话。新主控接收当前目标、验收条件和房间记录。'
                  : mode === 'invite'
                    ? '选择已有会话所在的设备和客户端。加入后由它主动收取消息，退出不会关闭原会话。'
                    : '由目标 Node 执行本机已经登记的动作，不启动模型。'}
            </p>
            {!code && mode !== 'run_action' && (
              <RecentAgents
                home={home}
                teamId={task.teamId}
                project={task.project}
                list={list}
                session={mode === 'invite'}
                busy={busy}
                verb={mode === 'invite' ? '生成新邀请码' : '选择'}
                onChoose={(x) => {
                  setSelection(key(x))
                  if (mode === 'invite') void submit(x)
                }}
              />
            )}
            {chosen ? (
              <>
                <label>
                  选择目标
                  <select
                    disabled={!!code}
                    value={key(chosen)}
                    onChange={(e) => setSelection(e.target.value)}
                  >
                    {list.map((x) => (
                      <option key={key(x)} value={key(x)}>
                        {mode === 'invite' && x.agent === 'claude'
                          ? 'Claude Desktop / Claude Code'
                          : x.actionId
                            ? x.actionId + ' · ' + x.version
                            : targetName(x)}{' '}
                        · {hostLabel(x)}
                      </option>
                    ))}
                  </select>
                </label>
                {mode === 'delegate_team' && (
                  <label>
                    分工目标
                    <textarea rows={3} value={job} onChange={(e) => setJob(e.target.value)} />
                  </label>
                )}
                {(mode === 'run_action' || mode === 'delegate_team') && (
                  <label>
                    输入文件
                    <select value={input} onChange={(e) => setInput(e.target.value)}>
                      <option value="">使用登记工作区</option>
                      {task.artifacts
                        .filter((f) => f.revision === task.revision && f.kind === 'patch')
                        .map((f) => (
                          <option value={f.id} key={f.id}>
                            {f.name} · {f.sha256.slice(0, 8)}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
                {code ? (
                  <div className="invite">
                    <p>
                      复制到这台电脑的
                      {chosen.agent === 'claude' ? ' Claude Desktop 或 Claude Code ' : ''}
                      已有会话。邀请码 5 分钟内一次有效。
                    </p>
                    <code>{instruction}</code>
                    <button
                      className="primary"
                      onClick={async () => {
                        await navigator.clipboard.writeText(instruction)
                        markCopied(true)
                      }}
                    >
                      {copied ? <Check /> : <Copy />}
                      {copied ? '已复制' : '复制邀请'}
                    </button>
                  </div>
                ) : (
                  <button
                    disabled={busy || (mode === 'delegate_team' && !job.trim())}
                    className="primary"
                    onClick={() => submit(chosen)}
                  >
                    {mode === 'invite' ? '生成邀请码' : title[mode]}
                  </button>
                )}
              </>
            ) : (
              <small>
                {task.teamId
                  ? '没有其他可用的团队智能体。请在扁平团队中检查共享状态。'
                  : '没有可用目标，请先在设备上登记。'}
              </small>
            )}
            {error && <p className="danger">{error}</p>}
          </div>
        </div>
      )}
    </div>
  )
}
