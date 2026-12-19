import { RecentAgents } from './invitations.tsx'
import { useMessageFiles } from './message-files.tsx'
import { SkillSelect, skillRefs } from './skills.tsx'
import { NativePicker, nativeTarget, type Picks } from './native-skills.tsx'
import { useState } from 'react'
import { Split, Send, PenLine, ArrowRight, Monitor, Settings2, ChevronDown } from 'lucide-react'
import type { Fork, Skill } from '../../../packages/protocol/index.ts'
import { type Home, type Selection, targets, targetKey, hostLabel, targetName } from './catalog.ts'
import { ChatRoster } from './chat-roster.tsx'
import { Forks, validForks, defaultForks } from './forks.tsx'
import { ChooseFolder } from './desktop.tsx'
type StartProps = { initial?: Selection; home: Home; busy: boolean; create: (data: object) => void }
const example = '修复 CSV 导出中文乱码。请让另一台电脑上的 Harness 独立复测，把补丁和测试报告发回这里。'

export function TeamChoice({
  home,
  value,
  onChange,
}: {
  home: Home
  value: string
  onChange: (id: string) => void
}) {
  if (!home.teams.length && !value) return null
  return (
    <div className="team-choice">
      <label>
        协作范围
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">个人项目</option>
          {value && !home.teams.some((t) => t.id === value) && (
            <option value={value} disabled>
              已退出团队
            </option>
          )}
          {home.teams.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} · {t.creator} 的团队
            </option>
          ))}
        </select>
      </label>
      {value && <small>团队成员都能查看本次房间、附件和项目记忆。</small>}
    </div>
  )
}

export function Discussion({ home, busy, create, initial }: StartProps) {
  const [teamId, setTeam] = useState(initial?.teamId ?? '')
  const [project, setProject] = useState(initial?.target?.project ?? initial?.project ?? '')
  const [selected, select] = useState<string[]>(initial?.target ? [targetKey(initial.target)] : [])
  const [text, setText] = useState(initial?.notebook ?? '')
  const [source, setSource] = useState('')
  const [moderated, enable] = useState(false)
  const [executeOnce, allowFirst] = useState('')
  const [firstOnly, onlyDiscuss] = useState(false)
  const [primary, pickPrimary] = useState('')
  const [includeShared, include] = useState(true)
  const provider = home.devices.find(
    (d) => d.manager === 'dsh' && d.groupRouting && d.online && !d.paused,
  )
  const [forks, edit] = useState<Fork[]>([])
  const [skills, setSkills] = useState<Skill[]>([])
  const [native, pickNative] = useState<Picks>({})
  const [draftId] = useState(() => crypto.randomUUID())
  const files = useMessageFiles()
  const options = targets(home, teamId).filter((x) => x.agent !== 'action')
  const team = home.teams.find((t) => t.id === teamId)
  const projects = [...new Set([...options.map((x) => x.project), ...(team?.projects ?? [])])]
  if (team && !projects.length) projects.push('团队交流')
  const current = project || projects[0]
  const sendNow = !!text.trim() || !!files.count
  const list = options.filter((x) => x.project === current)
  const chosen = list.filter((x) => !x.blocked && selected.includes(targetKey(x)))
  const parent = chosen.find((x) => targetKey(x) === source && x.canFork)
  const single = chosen.length === 1 && !forks.length
  const count = chosen.length + forks.length
  const candidates = chosen.filter(
    (x) =>
      x.owner === home.owner &&
      x.chatPermissions &&
      (!teamId ||
        home.teams
          .find((t) => t.id === teamId)
          ?.targets.some((y) => y.shareId === x.shareId && y.mode === 'work')),
  )
  const autoRoute = !!provider && moderated && count > 1
  const manual = home.defaultExecution && !firstOnly && !autoRoute && candidates.length > 1
  const offerOnce = sendNow && !home.defaultExecution && !autoRoute && candidates.length > 0
  const once = offerOnce && candidates.find((x) => targetKey(x) === executeOnce)
  const skillCount =
    skills.length + (sendNow ? chosen.reduce((n, x) => n + (native[targetKey(x)]?.length ?? 0), 0) : 0)
  const extras = [
    forks.length ? forks.length + ' 个分身' : '',
    autoRoute ? '大总管' : '',
    skillCount ? skillCount + ' 项技能' : '',
    once ? targetName(once) + ' · 首条执行' : '',
  ].filter(Boolean)
  const first =
    candidates.find((x) => targetKey(x) === primary) ??
    candidates.find((x) => native[targetKey(x)]?.length) ??
    candidates[0]
  const clear = () => {
    if (initial?.notebook) setText('')
    files.clear()
    allowFirst('')
    pickPrimary('')
    onlyDiscuss(false)
    pickNative({})
    select([])
    setSource('')
    enable(false)
    edit([])
  }
  const ready =
    !busy &&
    !files.busy &&
    !!current &&
    (chosen.length > 0 || !!team) &&
    chosen.length === selected.length &&
    (!forks.length || (!!parent && validForks(forks)))
  async function start() {
    if (!ready) return
    const uploadIds = files.count ? await files.stage() : []
    if (!uploadIds) return
    create({
      uploadIds: uploadIds.length ? uploadIds : undefined,
      discussion: true,
      executorIndex: sendNow && manual ? chosen.indexOf(first) : undefined,
      discussionOnly: home.defaultExecution && firstOnly,
      direct: single,
      moderated: autoRoute,
      includeShared: !!teamId && includeShared,
      teamId: teamId || undefined,
      project: current,
      goal: text.trim() ? text : files.count ? '请查看所附文件' : '',
      draftId,
      skills: skillRefs(skills),
      peers: [
        ...chosen.map((a) => ({
          ...nativeTarget(a, native),
          executeOnce: once === a,
        })),
        ...forks.map((fork) => ({ ...nativeTarget(parent!, native), fork })),
      ],
    })
  }
  return (
    <main className="draft discussion">
      <form
        {...files.receive}
        onSubmit={async (e) => {
          e.preventDefault()
          start()
        }}
      >
        <div className="scope-row">
          <TeamChoice
            home={home}
            value={teamId}
            onChange={(value) => {
              setTeam(value)
              setSkills([])
              setProject('')
              clear()
            }}
          />
          <label>
            项目
            <select
              value={current ?? ''}
              onChange={(e) => {
                setProject(e.target.value)
                clear()
              }}
            >
              {!projects.length && <option value="">暂无项目</option>}
              {projects.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="chat-choose">
          <h2>选择成员</h2>
          <small>
            {count ? '已选 ' + count + ' 位' : team ? '可先建群，稍后加 AI' : '选一位单聊，多位建群'}
          </small>
        </div>
        {!!list.length && (
          <ChatRoster
            key={JSON.stringify([teamId, current])}
            home={home}
            teamId={teamId}
            project={current}
            list={list}
            selected={selected}
            busy={busy}
            onChoose={(x) => {
              const id = targetKey(x)
              const active = selected.includes(id)
              select(active ? selected.filter((k) => k !== id) : [...selected, id])
              if (active) {
                if (executeOnce === id) allowFirst('')
                if (primary === id) pickPrimary('')
                if (source === id) {
                  setSource('')
                  edit([])
                }
                pickNative({ ...native, [id]: [] })
              }
            }}
          />
        )}
        {!list.length && (
          <div className="chat-empty">
            {teamId ? (
              <a href="#teams">前往团队共享智能体</a>
            ) : (
              <a href="#devices">前往我的设备，绑定电脑或登记项目</a>
            )}
          </div>
        )}
        {chosen.length !== selected.length && (
          <small className="danger">
            所选成员已离线或撤回。
            <button type="button" className="link" onClick={clear}>
              重新选择
            </button>
          </small>
        )}
        <label>
          第一条消息 <small>选填</small>
          <textarea
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.shiftKey) {
                e.preventDefault()
                start()
              }
            }}
            placeholder="输入消息，或留空创建对话…"
          />
        </label>
        <div className="draft-files">{files.preview}</div>
        {home.defaultExecution && (
          <div className="first-access">
            <small>你的 AI 默认使用最高执行权限</small>
            {sendNow && (
              <>
                {manual && (
                  <label>
                    首条执行成员
                    <select
                      value={primary && candidates.some((x) => targetKey(x) === primary) ? primary : ''}
                      onChange={(e) => pickPrimary(e.target.value)}
                    >
                      <option value="">
                        自动 · {targetName(first)} · {first.nodeName}
                      </option>
                      {candidates.map((x) => (
                        <option key={targetKey(x)} value={targetKey(x)}>
                          {targetName(x)} · {x.nodeName}
                        </option>
                      ))}
                    </select>
                    <small>其余成员只讨论。进入群聊后可给多位 AI 分别指定分工。</small>
                  </label>
                )}
                {candidates.length > 0 && (
                  <label className="grant first-permission">
                    <input
                      type="checkbox"
                      checked={firstOnly}
                      onChange={(e) => onlyDiscuss(e.target.checked)}
                    />
                    首条只讨论
                  </label>
                )}
              </>
            )}
          </div>
        )}
        <details className="chat-settings">
          <summary>
            <Settings2 />
            更多设置{' '}
            <small>
              {extras.join(' · ') ||
                [
                  '技能',
                  chosen.some((x) => x.canFork) && '分身',
                  provider && count > 1 && '大总管',
                  offerOnce && '首条执行',
                ]
                  .filter(Boolean)
                  .join('、')}
            </small>
            <ChevronDown />
          </summary>
          {offerOnce && (
            <label>
              首条执行权限
              <select value={once ? executeOnce : ''} onChange={(e) => allowFirst(e.target.value)}>
                <option value="">只讨论</option>
                {candidates.map((a) => (
                  <option key={targetKey(a)} value={targetKey(a)}>
                    {targetName(a)} · {hostLabel(a)} 执行
                  </option>
                ))}
              </select>
              {once && <small>可运行命令、启动应用和修改文件。之后自动恢复讨论。</small>}
            </label>
          )}
          {!forks.length && chosen.some((x) => x.canFork) && (
            <button
              type="button"
              className="link add-forks"
              onClick={() => {
                setSource(targetKey(chosen.find((x) => x.canFork)!))
                edit([{ name: '复核员', goal: '独立核对其他成员的观点，找出遗漏并提出建议。' }])
              }}
            >
              <Split />
              添加 Codex 临时分身
            </button>
          )}
          {!!forks.length && (
            <>
              {chosen.filter((x) => x.canFork).length > 1 && (
                <label>
                  分身来源
                  <select value={source} onChange={(e) => setSource(e.target.value)}>
                    {chosen
                      .filter((x) => x.canFork)
                      .map((x) => (
                        <option key={targetKey(x)} value={targetKey(x)}>
                          {targetName(x)} · {hostLabel(x)}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              <Forks chat rows={forks} change={edit} />
            </>
          )}
          {provider && count > 1 && (
            <div className="new-moderator">
              <label className="grant">
                <input
                  type="checkbox"
                  checked={moderated}
                  onChange={(e) => {
                    enable(e.target.checked)
                    allowFirst('')
                  }}
                />
                开启群聊大总管
              </label>
              <small>
                {moderated
                  ? '从第一条消息开始按需选择回答者。手动 @ 时按你的选择发送。'
                  : '未开启时，默认由已选的群内 AI 一起回复。'}
              </small>
              {teamId && moderated && (
                <label className="grant">
                  <input
                    type="checkbox"
                    checked={includeShared}
                    onChange={(e) => include(e.target.checked)}
                  />
                  允许邀请同项目已共享的 AI
                </label>
              )}
            </div>
          )}
          <SkillSelect home={home} teamId={teamId} value={skills} change={setSkills} />
          {sendNow && <NativePicker options={chosen} mode="chat" value={native} change={pickNative} />}
        </details>
        <div className="chat-start-actions">
          {files.button}
          <small>{home.defaultExecution || once ? '粘贴或拖入附件' : '默认只讨论'}</small>
          <button disabled={!ready} className="primary">
            <Send />
            {sendNow ? (single ? '开始对话' : '开始群聊') : single ? '创建对话' : '创建群聊'}
          </button>
        </div>
      </form>
    </main>
  )
}
export function NewTask({
  home,
  create,
  busy,
  devices,
  initial,
}: {
  initial?: Selection
  home: Home
  create: (p: object) => void
  busy: boolean
  devices: () => void
}) {
  const [skills, setSkills] = useState<Skill[]>([])
  const [native, pickNative] = useState<Picks>({})
  const [draftId] = useState(() => crypto.randomUUID())
  const files = useMessageFiles()
  const [placement, setPlacement] = useState('auto')
  const [teamId, setTeam] = useState(initial?.teamId ?? '')
  const options = targets(home, teamId, true)
  const rank = (x: (typeof options)[number]) =>
    (x.workspaceId === home.local?.workspaceId ? 8 : 0) +
    (x.nodeId === home.local?.nodeId ? 4 : 0) +
    (x.agent === x.lastAgent ? 2 : 0) +
    (x.agent === 'codex' ? 1 : 0)
  options.sort((a, b) => rank(b) - rank(a))
  const projects = [...new Set(options.map((x) => x.project))]
  const [project, setProject] = useState(initial?.target?.project ?? initial?.project ?? '')
  const [choice, choose] = useState(initial?.target ? targetKey(initial.target) : '')
  const [forks, setForks] = useState<Fork[]>([])
  const [sourceMsg, sourceMessage] = useState(initial?.message)
  const [goal, setGoal] = useState(sourceMsg?.text.slice(0, 16000) ?? '')
  const [includeFiles, include] = useState(false)
  function changeScope() {
    files.clear()
    pickNative({})
    if (sourceMsg) {
      sourceMessage(undefined)
      setGoal('')
    }
  }
  const [criteria, setCriteria] = useState('')
  const list = options.filter((x) => x.project === (project || projects[0]))
  const key = targetKey
  const current =
    choice || teamId ? list.find((x) => key(x) === choice && !x.blocked) : list.find((x) => !x.blocked)
  return (
    <main className="draft">
      <form
        {...files.receive}
        onSubmit={async (e) => {
          e.preventDefault()
          if (!current || !validForks(forks) || files.busy) return
          const uploadIds = files.count && current.agent !== 'action' ? await files.stage() : []
          if (!uploadIds) return
          create({
            ...nativeTarget(current, native),
            uploadIds: uploadIds.length ? uploadIds : undefined,
            origin: sourceMsg
              ? { taskId: sourceMsg.taskId, seq: sourceMsg.seq, includeFiles }
              : undefined,
            goal: goal.trim() ? goal : uploadIds.length || includeFiles ? '请查看所附文件' : '',
            criteria,
            placement,
            draftId,
            skills: current?.agent === 'action' ? [] : skillRefs(skills),
            forks: forks.length ? forks : undefined,
          })
        }}
      >
        <span className="icon">
          <PenLine />
        </span>
        <h1>新建任务</h1>
        {sourceMsg && (
          <p className="converted">
            已带入 <a href={'#' + sourceMsg.taskId}>原消息 #{sourceMsg.seq}</a>
            ，请确认任务目标和执行成员。
            {sourceMsg.text.length > 16000 ? '仅带入前 16000 字。' : ''}
          </p>
        )}
        {!!sourceMsg?.attachments?.length && (
          <label className="grant">
            <input type="checkbox" checked={includeFiles} onChange={(e) => include(e.target.checked)} />
            同时带入原消息的 {sourceMsg.attachments.length} 个附件（{sourceMsg.attachments.join('、')}）
          </label>
        )}
        <p>选择项目和主 Agent，其他成员可以在任务开始后加入。</p>
        <TeamChoice
          home={home}
          value={teamId}
          onChange={(id) => {
            changeScope()
            setTeam(id)
            setSkills([])
            setProject('')
            choose('')
            setPlacement('auto')
            setForks([])
          }}
        />
        {!teamId && <ChooseFolder />}
        {!projects.length && teamId ? (
          <p>
            此团队还没有共享的智能体。请先在<a href="#teams">扁平团队</a>中设置共享。
          </p>
        ) : !projects.length ? (
          <button type="button" onClick={devices}>
            <Monitor /> 暂无在线工作区，前往设备管理
          </button>
        ) : (
          <>
            <label>
              项目
              <select
                value={project || projects[0]}
                onChange={(e) => {
                  changeScope()
                  setProject(e.target.value)
                  choose('')
                  setPlacement('auto')
                  setForks([])
                }}
              >
                {projects.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            <label>
              执行机与主 Agent / 登记动作
              <select
                value={current ? key(current) : ''}
                onChange={(e) => {
                  choose(e.target.value)
                  setPlacement('auto')
                  setForks([])
                }}
              >
                {!current && (
                  <option value="" disabled>
                    请选择成员、主机和智能体
                  </option>
                )}
                {list.map((x) => (
                  <option key={key(x)} value={key(x)} disabled={!!x.blocked}>
                    {x.blocked ? x.blocked + ' · ' : ''}
                    {home.local?.nodeId === x.nodeId ? '本机 · ' : ''}
                    {x.actionId ? x.actionId + ' · ' + x.version : targetName(x)} · {hostLabel(x)}
                  </option>
                ))}
              </select>
            </label>
            <RecentAgents
              home={home}
              teamId={teamId}
              project={project || projects[0]}
              list={list}
              selected={current ? [key(current)] : []}
              busy={busy}
              verb="选择主控"
              onChoose={(x) => {
                choose(key(x))
                setPlacement('auto')
                setForks([])
              }}
            />
            {current && (
              <div className="place">
                {current.activeTask && (
                  <p>
                    此工作区正在运行任务。<a href={'#' + current.activeTask}>继续原任务</a>
                  </p>
                )}
                <label>
                  写入位置
                  <select value={placement} onChange={(e) => setPlacement(e.target.value)}>
                    <option value="auto">
                      {current.base ? '当前目录 · 并行时自动创建独立工作树' : '当前目录 · 被占用时排队'}
                    </option>
                    {current.base && <option value="worktree">独立工作树 · 从当前提交开始</option>}
                    <option value="queue">使用当前目录 · 被占用时排队</option>
                  </select>
                </label>
                <small>
                  {current.alias} · {current.base ? current.base.slice(0, 10) : '普通目录'}
                  {current.dirty ? ' · 有未提交修改，独立工作树不包含这些修改。' : ''}
                </small>
              </div>
            )}
            {current?.canFork &&
              (forks.length ? (
                <Forks rows={forks} change={setForks} git={!!current.base} />
              ) : (
                <button
                  type="button"
                  className="link add-forks"
                  onClick={() => setForks(defaultForks())}
                >
                  <Split />
                  添加 Codex 临时分身
                </button>
              ))}
            {current?.agent !== 'action' && (
              <SkillSelect home={home} teamId={teamId} value={skills} change={setSkills} />
            )}
            {current && current.agent !== 'action' && (
              <NativePicker options={[current]} mode="task" value={native} change={pickNative} />
            )}
            <label>
              任务目标（选填）
              <textarea
                rows={4}
                autoFocus
                placeholder="留空先创建任务，进入后再启动…"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
              />
            </label>
            {!teamId && current?.project === 'CSV' && current.agent !== 'action' && (
              <button
                className="link"
                type="button"
                onClick={() => {
                  setGoal(example)
                  setCriteria('中文内容正确，保留 UTF-8 BOM 与 CRLF。运行 node --test test.mjs 通过。')
                }}
              >
                填入 CSV 示例
              </button>
            )}
            <label>
              验收条件 <small>可选</small>
              <textarea
                rows={2}
                value={criteria}
                onChange={(e) => setCriteria(e.target.value)}
                placeholder="怎样判断任务已经完成？"
              />
            </label>
            {current?.agent !== 'action' && (
              <div className="draft-files">
                {files.button}
                <small>粘贴截图或拖入文件</small>
                {files.preview}
              </div>
            )}
            <button disabled={busy || files.busy || !current || !validForks(forks)} className="primary">
              {goal.trim() || files.count || includeFiles ? '开始任务' : '创建任务'} <ArrowRight />
            </button>
          </>
        )}
      </form>
    </main>
  )
}
