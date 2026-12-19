import { RecentAgents } from './invitations.tsx'
import { useEffect, useState } from 'react'
import {
  Check,
  CodeXml,
  FileCode,
  FolderGit2,
  FolderSearch,
  LockKeyhole,
  GitBranch,
  Plus,
  ScanSearch,
  Upload,
  X,
} from 'lucide-react'
import type { Artifact, Room, Skill } from '../../../packages/protocol/index.ts'
import { type Home, type Selection, targets, targetKey, targetName, hostLabel } from './catalog.ts'
import { TeamChoice } from './start.tsx'
import { SkillSelect, skillRefs } from './skills.tsx'
import { NativePicker, nativeTarget, type Picks } from './native-skills.tsx'
import { Avatar, api, fileSize } from './ui.tsx'

type Source = { path: string; text?: string; size?: number; artifactId?: string }
const bytes = (s: Source) => s.size ?? new TextEncoder().encode(s.text ?? '').length
type Props = {
  initial?: Selection
  home: Home
  busy: boolean
  origin?: string
  create: (p: object) => void
}
export function ReviewStart({ home, busy, origin, create, initial }: Props) {
  const linked = home.tasks.find((t) => t.id === origin)
  const [teamId, setTeam] = useState(linked?.teamId ?? initial?.teamId ?? '')
  const preset = linked ? undefined : initial?.target
  const [project, pickProject] = useState(linked?.project ?? preset?.project ?? initial?.project ?? '')
  const [location, chooseSource] = useState(
    preset && home.devices.some((d) => d.id === preset.nodeId)
      ? preset.nodeId + '/' + preset.workspaceId
      : '',
  )
  const [sourceMsg, sourceMessage] = useState(initial?.message)
  const [goal, setGoal] = useState(
    linked ? '交叉评审 · ' + linked.goal.slice(0, 150) : (initial?.message?.text.slice(0, 2000) ?? ''),
  )
  const [rounds, setRounds] = useState(3)
  const [chosen, pick] = useState<string[]>(preset ? [targetKey(preset)] : [])
  const [skills, select] = useState<Skill[]>([])
  const [native, pickNative] = useState<Picks>({})
  const [pasted, setPaste] = useState('')
  const [path, rename] = useState('snippet.ts')
  const [files, attach] = useState<Source[]>([])
  const [originals, original] = useState<Artifact[]>([])
  const [tab, switchTab] = useState<'project' | 'paste' | 'workspace' | 'task'>(
    linked ? 'task' : 'project',
  )
  const whole = tab === 'project'
  const [error, warn] = useState('')
  const [draftId] = useState(() => crypto.randomUUID())
  const options = targets(home, teamId, true).filter((t) => t.agent !== 'action')
  const projects = [...new Set([...(linked ? [linked.project] : []), ...options.map((x) => x.project)])]
  const current = project || projects[0]
  const candidates = options.filter((x) => x.project === current)
  const dirs = reviewDirectories(home, current, teamId, true)
  const source = location
    ? dirs.find((w) => w.key === location)
    : dirs.length === 1
      ? dirs[0]
      : undefined
  const eligible = (x: (typeof candidates)[number]) => x.reviewCapable && (!whole || x.projectReview)
  const reviewers = candidates.filter((x) => eligible(x) && !x.blocked && chosen.includes(targetKey(x)))
  const sources = pasted.trim() ? [...files, { path, text: pasted }] : files
  const size = sources.reduce((n, f) => n + bytes(f), 0)
  const duplicate = new Set(sources.map((f) => f.path.trim())).size !== sources.length
  const ready =
    !busy &&
    !!current &&
    reviewers.length >= 2 &&
    reviewers.length === chosen.length &&
    (whole
      ? !!source
      : sources.length > 0 && size <= 98304 && !duplicate && sources.every((x) => x.path.trim()))
  useEffect(() => {
    if (linked)
      api<Room>('/tasks/' + linked.id)
        .then((r) => original(r.task.artifacts.filter((a) => a.revision === r.task.revision)))
        .catch((e) => warn(e.message))
  }, [origin])
  function reset() {
    if (sourceMsg) {
      sourceMessage(undefined)
      setGoal('')
    }
    chooseSource('')
    pickNative({})
    pick([])
    attach([])
    setPaste('')
    warn('')
  }
  function add(file: Source) {
    if (files.some((f) => f.path === file.path)) {
      warn('已选同名文件，请先移除再添加。')
      return
    }
    warn('')
    attach((prev) => [...prev, file])
  }
  return (
    <main className="review-page">
      <div className="review-inner">
        <header className="review-header">
          <div>
            <h1>多智能体交叉评审</h1>
            <p>先独立找问题，再互相复核和追问。你决定是否生成修复补丁。</p>
          </div>
          <span className="review-badge">
            <ScanSearch />
            Reviewer
          </span>
        </header>
        <form
          className="review-layout"
          onSubmit={(e) => {
            e.preventDefault()
            if (ready)
              create({
                draftId,
                project: current,
                teamId: teamId || undefined,
                goal:
                  goal.trim() || (whole ? '检查整个项目 · ' + current : '交叉评审 · ' + sources[0].path),
                origin: sourceMsg ? { taskId: sourceMsg.taskId, seq: sourceMsg.seq } : undefined,
                reviewers: reviewers.map((x) => nativeTarget(x, native)),
                review: whole
                  ? { rounds, workspace: { nodeId: source!.nodeId, workspaceId: source!.workspaceId } }
                  : { rounds, files: sources, sourceTask: linked?.id },
                skills: skillRefs(skills),
              })
          }}
        >
          <section className="review-card">
            <h2>评审范围</h2>
            {sourceMsg && (
              <p className="converted">
                已用 <a href={'#' + sourceMsg.taskId}>原消息 #{sourceMsg.seq}</a> 填写关注点。
                {sourceMsg.attachments?.length ? '原消息附件不会自动加入评审。' : ''}
                {sourceMsg.text.length > 2000 ? '仅带入前 2000 字。' : ''}
              </p>
            )}
            {linked ? (
              <p>
                来自<a href={'#' + linked.id}>「{linked.goal.slice(0, 72)}」</a> · {current}
              </p>
            ) : (
              <div className="scope-row">
                <TeamChoice
                  home={home}
                  value={teamId}
                  onChange={(id) => {
                    setTeam(id)
                    pickProject('')
                    select([])
                    reset()
                  }}
                />
                <label>
                  项目
                  <select
                    value={current ?? ''}
                    onChange={(e) => {
                      pickProject(e.target.value)
                      reset()
                    }}
                  >
                    {!projects.length && <option value="">暂无在线项目</option>}
                    {projects.map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            <label>
              重点关注
              <textarea
                rows={2}
                maxLength={2000}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder={
                  whole
                    ? '选填，例如只查实时性和资源管理，重点关注任务阻塞、栈和内存占用。'
                    : '例如，检查空输入、重试上限和兼容性，并给出复现方法。'
                }
              />
            </label>
            <div className="review-tabs">
              <button type="button" aria-pressed={whole} onClick={() => switchTab('project')}>
                <FolderSearch />
                整个项目
              </button>
              {linked && (
                <button type="button" aria-pressed={tab === 'task'} onClick={() => switchTab('task')}>
                  任务附件
                </button>
              )}
              <button type="button" aria-pressed={tab === 'paste'} onClick={() => switchTab('paste')}>
                <CodeXml />
                粘贴代码
              </button>
              <button
                type="button"
                aria-pressed={tab === 'workspace'}
                onClick={() => switchTab('workspace')}
              >
                <FolderGit2 />
                项目文件
              </button>
              <label className="review-upload">
                <Upload />
                上传文件
                <input
                  type="file"
                  multiple
                  aria-label="上传评审文件"
                  onChange={async (e) => {
                    const list = Array.from(e.target.files ?? [])
                    e.target.value = ''
                    try {
                      const staged: Source[] = []
                      for (const file of list) {
                        if (file.size > 98304) throw Error('单次提交最多 96 KiB。')
                        const content = new TextDecoder('utf-8', { fatal: true }).decode(
                          await file.arrayBuffer(),
                        )
                        if (!content.trim() || content.includes('\0')) throw Error('请选择非空文本文件')
                        staged.push({ path: file.name, text: content })
                      }
                      attach((prev) => [...prev, ...staged])
                      if (whole && staged.length) switchTab('paste')
                      warn('')
                    } catch (err) {
                      warn((err as Error).message)
                    }
                  }}
                />
              </label>
            </div>
            {whole ? (
              <div className="project-review-scope">
                {dirs.length ? (
                  <>
                    <label>
                      项目来源
                      <select
                        aria-label="项目来源"
                        value={source?.key ?? ''}
                        onChange={(e) => chooseSource(e.target.value)}
                      >
                        {!source && (
                          <option value="" disabled>
                            请选择要检查的主机和目录
                          </option>
                        )}
                        {dirs.map((w) => (
                          <option key={w.key} value={w.key}>
                            {w.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    {source && (
                      <div className="project-snapshot">
                        <strong>
                          <LockKeyhole />
                          只读快照
                        </strong>
                        <span>
                          <GitBranch />
                          {source.base ? source.base.slice(0, 9) : '当前目录'}
                          {source.dirty ? ' · 含未提交改动' : ''}
                        </span>
                        <p>
                          无需粘贴或上传。评审者从整个项目检索，按需读代码，报告列出实际查阅的文件和行号。
                        </p>
                        <small>
                          开始时固定工作区内容。跳过 Git
                          忽略的未跟踪文件、常见密钥文件、构建目录、链接、非 UTF-8 文本和超过 8 MiB
                          的单个文件。
                        </small>
                      </div>
                    )}
                    {!source && (
                      <p>同一项目的各台主机可能进度不同。所有评审者会使用你选定的同一份快照。</p>
                    )}
                  </>
                ) : (
                  <p>
                    当前项目没有你自己的在线目录。请在项目所在电脑的目录里运行 <code>collab .</code>，或
                    <a href="#install">更新助手</a>。
                  </p>
                )}
                {!!sources.length && <p>已暂存的 {sources.length} 份手动材料不参与本次项目评审。</p>}
              </div>
            ) : tab === 'paste' ? (
              <div className="code-input">
                <input
                  aria-label="代码文件名"
                  maxLength={300}
                  placeholder="相对路径，例如 src/check.ts"
                  value={path}
                  onChange={(e) => rename(e.target.value)}
                />
                <textarea
                  aria-label="待审代码"
                  rows={10}
                  value={pasted}
                  spellCheck={false}
                  onChange={(e) => setPaste(e.target.value)}
                  placeholder="粘贴需要交叉检查的代码…"
                />
                <button
                  type="button"
                  disabled={!pasted.trim() || !path.trim() || duplicate}
                  className="link"
                  onClick={() => {
                    add({ path, text: pasted })
                    rename('')
                    setPaste('')
                  }}
                >
                  <Plus />
                  保留并添加下一份
                </button>
              </div>
            ) : tab === 'task' ? (
              <div className="source-browser">
                {originals.length === 0 && (
                  <p>当前版本没有附件。可以改用粘贴代码、项目文件或上传文件。</p>
                )}
                {originals.map((f) => (
                  <button
                    type="button"
                    key={f.id}
                    disabled={f.size > 98304 || files.some((x) => x.artifactId === f.id)}
                    onClick={() => add({ artifactId: f.id, path: f.name, size: f.size })}
                  >
                    <FileCode />
                    {f.name}
                    <Plus />
                  </button>
                ))}
              </div>
            ) : (
              <ProjectFiles
                key={teamId + current}
                home={home}
                project={current}
                teamId={teamId}
                files={files}
                add={add}
              />
            )}
            {!whole && (
              <>
                {files.map((f, i) => (
                  <div className="selected-source" key={i}>
                    <FileCode />
                    <b>{f.path}</b>
                    <small>{fileSize(bytes(f))}</small>
                    <button
                      type="button"
                      aria-label={'移除 ' + f.path}
                      className="plain"
                      onClick={() => attach((prev) => prev.filter((_, j) => i !== j))}
                    >
                      <X />
                    </button>
                  </div>
                ))}
                {tab !== 'paste' && pasted.trim() && <small>还将提交粘贴区的 {path}</small>}
                <small className={size > 98304 ? 'danger' : ''}>
                  {sources.length} 份材料 · {fileSize(size)} / 96 KiB · 按当前文本固定快照
                </small>
                {sources.some((f) => /\.(patch|diff)$/i.test(f.path)) && (
                  <p>差异文件按文本评审。需要生成修复补丁时，请提供对应的源代码。</p>
                )}
                {duplicate && <p role="alert">检测到同名文件，请修改相对路径。</p>}
              </>
            )}
            {teamId && (
              <p>
                {whole
                  ? '团队评审者可查阅所选项目快照，评审证据和报告对本团队可见。'
                  : '选中的代码、评审意见和报告对本团队可见。'}
              </p>
            )}
            {error && <p role="alert">{error}</p>}
          </section>
          <section className="review-card">
            <h2>
              评审成员 <small>已选 {reviewers.length} 位</small>
            </h2>
            <p>至少两位。可使用不同机器、不同模型或同一台 Codex 的不同固定角色。</p>
            <RecentAgents
              home={home}
              teamId={teamId}
              project={current}
              list={candidates.filter(eligible)}
              selected={chosen}
              busy={busy}
              onChoose={(x) => pick([...chosen, targetKey(x)])}
            />
            <div className="reviewers">
              {candidates.map((x) => {
                const key = targetKey(x),
                  on = chosen.includes(key)
                const blocked = x.blocked || (!eligible(x) ? '需更新助手' : '')
                return (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={on}
                    disabled={!!blocked && !on}
                    onClick={() => pick((prev) => (on ? prev.filter((k) => k !== key) : [...prev, key]))}
                  >
                    <Avatar agent={x.agent} name={x.botName} />
                    <div>
                      <strong>{targetName(x)}</strong>
                      <small>
                        {hostLabel(x)} {blocked}
                      </small>
                    </div>
                    <span>{on && <Check />}</span>
                  </button>
                )
              })}
            </div>
            {reviewers.length !== chosen.length && (
              <button type="button" className="link danger" onClick={() => pick([])}>
                成员状态有变化，重新选择
              </button>
            )}
            {!candidates.length && (
              <p>
                请先在<a href={teamId ? '#teams' : '#agents'}>{teamId ? '扁平团队' : '我的智能体'}</a>
                准备在线成员。
              </p>
            )}
            <label>
              评审轮数
              <select value={rounds} onChange={(e) => setRounds(Number(e.target.value))}>
                {[2, 3, 4, 5, 6].map((n) => (
                  <option key={n} value={n}>
                    {n} 轮 · 独立 1 轮 + 交叉 {n - 1} 轮
                  </option>
                ))}
              </select>
            </label>
            <SkillSelect home={home} teamId={teamId} value={skills} change={select} />
            <NativePicker options={reviewers} mode="review" value={native} change={pickNative} />
            <button className="primary begin-review" disabled={!ready}>
              <ScanSearch />
              {busy && whole ? '正在固定快照…' : '开始 ' + rounds + ' 轮评审'}
            </button>
            <small>
              {whole ? '每轮可多次查阅。请保持来源主机在线。' : '每位评审者每轮独立运行一次。'}
              不会自动生成补丁。
            </small>
          </section>
        </form>
      </div>
    </main>
  )
}

function reviewDirectories(home: Home, project: string, teamId: string, whole: boolean) {
  return home.devices
    .filter(
      (d) => d.enabled && d.online && d.reviewCapable && (!whole || (d.projectReview && !d.paused)),
    )
    .flatMap((d) =>
      d.workspaces
        .filter(
          (w) =>
            (whole || w.base) &&
            !w.missing &&
            (teamId
              ? w.project.toLowerCase() === project?.toLowerCase() ||
                home.teams
                  .find((t) => t.id === teamId)
                  ?.targets.some(
                    (x) =>
                      x.nodeId === d.id && x.workspaceId === w.id && x.project === project && !x.blocked,
                  )
              : w.project === project),
        )
        .map((w) => ({
          nodeId: d.id,
          workspaceId: w.id,
          label: d.name + ' / ' + w.alias,
          key: d.id + '/' + w.id,
          base: w.base,
          dirty: w.dirty,
        })),
    )
}
function ProjectFiles({
  home,
  project,
  teamId,
  files,
  add,
}: {
  home: Home
  project: string
  teamId: string
  files: Source[]
  add: (f: Source) => void
}) {
  const dirs = reviewDirectories(home, project, teamId, false)
  const [key, select] = useState(''),
    [query, search] = useState('')
  const [list, setList] = useState<{ names: string[]; total: number }>()
  const [error, warn] = useState('')
  const [busy, lock] = useState(false)
  const current = key ? dirs.find((w) => w.key === key) : dirs[0]
  useEffect(() => {
    if (!current) return
    let active = true
    const timer = setTimeout(
      () =>
        api<{ names: string[]; total: number }>('/review-source', { ...current, query })
          .then((r) => {
            if (active) {
              setList(r)
              warn('')
            }
          })
          .catch((e) => {
            if (active) warn(e.message)
          }),
      200,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [current?.key, query])
  if (!current) return <p>当前项目没有你自己的在线 Git 目录。可以直接粘贴代码或上传文件。</p>
  return (
    <div className="source-browser">
      <select
        value={current.key}
        aria-label="代码来源"
        onChange={(e) => {
          select(e.target.value)
          setList(undefined)
        }}
      >
        {dirs.map((x) => (
          <option key={x.key} value={x.key}>
            {x.label}
          </option>
        ))}
      </select>
      <input
        type="search"
        value={query}
        onChange={(e) => search(e.target.value)}
        placeholder="按相对路径查找文件"
      />
      {error && <p role="alert">{error}</p>}
      <small>
        {list ? '匹配 ' + list.total + ' 项，显示前 100 项。只会提交选中的文件。' : '正在读取文件名…'}
      </small>
      <div className="review-filelist">
        {list?.names.map((path) => (
          <button
            type="button"
            key={path}
            disabled={busy || files.some((f) => f.path === path)}
            onClick={async () => {
              lock(true)
              try {
                const source = await api<Source>('/review-source', { ...current, path })
                add({ path, text: source.text })
                warn('')
              } catch (e) {
                warn((e as Error).message)
              } finally {
                lock(false)
              }
            }}
          >
            {path}
            <Plus />
          </button>
        ))}
      </div>
    </div>
  )
}
