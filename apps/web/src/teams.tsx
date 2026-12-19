import { RecentPeople } from './invitations.tsx'
import { useEffect, useState } from 'react'
import {
  UserPlus,
  Plus,
  ArrowRight,
  Copy,
  Check,
  MessagesSquare,
  PenLine,
  X,
  FolderOpen,
} from 'lucide-react'
import type { Team, TeamTarget } from '../../../packages/protocol/index.ts'
import { names, targetName, type Home, type Selection } from './catalog.ts'
import { Brand, LoginFrame } from './brand.tsx'
import { json, launch } from './desktop.tsx'
import { TeamFolders } from './team-folders.tsx'

type Ticket = Pick<Team, 'id' | 'name' | 'creator'> & { current?: string; joined?: boolean }
export function JoinTeam({ code, enter }: { code: string; enter: (id: string) => void }) {
  const [info, setInfo] = useState<Ticket>()
  const [name, setName] = useState('')
  const [error, show] = useState('')
  const [busy, lock] = useState(false)
  useEffect(() => {
    json<Ticket>('/teams/ticket', { code })
      .then(setInfo)
      .catch((e) => show(e.message))
  }, [code])
  async function join() {
    if (!info) return
    if (info.joined) return enter(info.id)
    lock(true)
    try {
      const team = await json<Ticket>('/teams/join', { code, name: info.current ?? name })
      enter(team.id)
    } catch (e) {
      show((e as Error).message)
    } finally {
      lock(false)
    }
  }
  return (
    <LoginFrame>
      <form
        className="join-team"
        onSubmit={(e) => {
          e.preventDefault()
          void join()
        }}
      >
        <Brand />
        <h1>{info ? info.name : error ? '邀请不可用' : '正在读取邀请…'}</h1>
        {info && (
          <>
            <p>
              {info.creator}{' '}
              邀请你加入扁平团队。成员可以使用团队共享的智能体、房间和项目记忆。加入后由你自己选择是否共享电脑。
            </p>
            {info.current ? (
              <strong>当前账号 · {info.current}</strong>
            ) : (
              <label>
                你的昵称
                <input
                  required
                  autoFocus
                  maxLength={64}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="同事在团队里看到的名字"
                />
              </label>
            )}
            <button className="primary" disabled={busy || (!info.current && !name.trim())}>
              {info.joined ? '打开团队' : '加入团队'} <ArrowRight />
            </button>
            {!info.joined && <small>本浏览器会记住登录 90 天。</small>}
            {!info.current && (
              <p>
                已有账号？请先在
                <a href="#general" target="_blank" rel="noopener">
                  工作台登录
                </a>
                ，然后刷新本页。
              </p>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {!info && error && <a href="#teams">返回工作台</a>}
      </form>
    </LoginFrame>
  )
}

type Run = (fn: () => Promise<void>) => Promise<boolean>
export function Teams({
  home,
  initial,
  choose,
  run,
  busy,
}: {
  home: Home
  initial?: Selection
  choose: (page: string, preset: Selection) => void
  run: Run
  busy: boolean
}) {
  const [id, setId] = useState(initial?.teamId)
  useEffect(() => {
    if (initial?.teamId) setId(initial.teamId)
  }, [initial])
  const [creating, create] = useState(false)
  const [name, setName] = useState('')
  const team = home.teams.find((t) => t.id === id) ?? home.teams[0]
  return (
    <main className="teams-page">
      <div className="teams-content">
        <header className="team-heading">
          <div>
            <h1>扁平团队</h1>
            <p>每个人都能发起讨论和任务。自己的电脑，由自己决定共享范围。</p>
          </div>
          {team && (
            <button onClick={() => create(!creating)}>
              <Plus />
              创建团队
            </button>
          )}
        </header>
        {(!team || creating) && (
          <form
            className="new-team"
            onSubmit={(e) => {
              e.preventDefault()
              void run(async () => {
                const result = await json<{ id: string }>('/teams', { name })
                setId(result.id)
                create(false)
                setName('')
              })
            }}
          >
            <label>
              团队名称
              <input
                required
                maxLength={64}
                placeholder="例如，产品研发组"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <button className="primary" disabled={busy || !name.trim()}>
              创建团队 <ArrowRight />
            </button>
          </form>
        )}
        {home.teams.length > 1 && (
          <select aria-label="切换团队" value={team.id} onChange={(e) => setId(e.target.value)}>
            {home.teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} · {t.creator}
              </option>
            ))}
          </select>
        )}
        {team ? (
          <TeamSpace key={team.id} {...{ team, home, choose, run, busy }} />
        ) : (
          <div className="team-intro">
            <h2>已经收到邀请？</h2>
            <p>直接打开同事发来的团队链接即可加入。无需为每个房间重新申请。</p>
          </div>
        )}
      </div>
    </main>
  )
}

function TeamSpace({
  home,
  team,
  choose,
  run,
  busy,
}: {
  home: Home
  team: Team
  choose: (page: string, preset: Selection) => void
  run: Run
  busy: boolean
}) {
  const [link, showLink] = useState('')
  const [copied, copy] = useState(false)
  const [sharing, share] = useState(false)
  const owner = home.owner === team.creator
  const teamId = team.id
  const available = team.targets.filter((x) => !x.blocked)
  function remove(person: string) {
    const leave = person === home.owner
    if (
      !confirm(
        (leave ? '退出团队' : '将 ' + person + ' 移出团队') +
          '？该成员的共享和发起的未完成任务会停止，未使用的邀请链接会失效。',
      )
    )
      return
    void run(async () => {
      await json('/teams/remove', { teamId, person })
      showLink('')
    })
  }
  function unshare(x: TeamTarget) {
    if (
      !confirm(
        '撤回 ' + x.nodeName + ' / ' + x.alias + ' 的 ' + targetName(x) + '？本团队使用它的运行会停止。',
      )
    )
      return
    void run(async () => {
      await json('/teams/unshare', { teamId, shareId: x.shareId })
    })
  }
  return (
    <>
      <section className="team-members">
        <header>
          <div>
            <h2>{team.name}</h2>
            <small>
              {team.people.length} 名成员 · {available.length} 个可用智能体
            </small>
          </div>
          <div className="team-launch">
            <button className="primary" onClick={() => choose('discuss', { teamId })}>
              <MessagesSquare />
              新建群聊
            </button>
            {available.some((x) => x.mode === 'work') && (
              <button onClick={() => choose('new', { teamId })}>
                <PenLine />
                新建任务
              </button>
            )}
            {owner ? (
              <button
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const r = await json<{ code: string }>('/teams/invite', { teamId })
                    showLink(location.origin + '/#join-team/' + r.code)
                    copy(false)
                  })
                }
              >
                <UserPlus />
                生成邀请链接
              </button>
            ) : (
              <button className="plain" onClick={() => remove(home.owner)}>
                退出团队
              </button>
            )}
          </div>
        </header>
        <div className="team-people">
          {team.people.map((person) => (
            <div key={person}>
              {person}
              {person === home.owner ? '（我）' : ''}
              {owner && person !== home.owner && (
                <button
                  className="plain"
                  disabled={busy}
                  onClick={() => remove(person)}
                  aria-label={'移除 ' + person}
                >
                  <X />
                </button>
              )}
            </div>
          ))}
        </div>
        {owner && (
          <RecentPeople
            home={home}
            target={team.id}
            scope="team"
            label={team.name}
            members={team.people}
          />
        )}
        {link && (
          <div className="team-invite">
            <small>每条链接供一位新成员使用，24 小时内有效。邀请下一位时请生成新链接。</small>
            <div>
              <input
                aria-label="团队邀请链接"
                value={link}
                readOnly
                onFocus={(e) => e.target.select()}
              />
              <button
                onClick={async () => {
                  await navigator.clipboard.writeText(link)
                  copy(true)
                }}
              >
                {copied ? <Check /> : <Copy />}
                {copied ? '已复制' : '复制链接'}
              </button>
            </div>
          </div>
        )}
      </section>
      <section className="team-list">
        <header>
          <div>
            <h2>团队共享目录</h2>
            <p>全员可见目录别名、主机和已共享的智能体。选定 AI 即可聊天或派工。</p>
          </div>
          <button className="primary" onClick={() => share(!sharing)}>
            {sharing ? <X /> : <Plus />}
            {sharing ? '收起共享设置' : '共享我的智能体'}
          </button>
        </header>
        {sharing && (
          <Publish
            key={home.local?.workspaceId}
            {...{ team, home, run, busy }}
            done={() => share(false)}
          />
        )}
        {team.targets.length > 0 ? (
          <TeamFolders team={team} viewer={home.owner} choose={choose} busy={busy} unshare={unshare} />
        ) : (
          !sharing && (
            <div className="team-intro">
              <h3>还没有共享的目录</h3>
              <p>
                在自己的电脑上
                <a href="#install" target="_blank" rel="noopener">
                  安装助手
                </a>
                ，用自己的账号完成绑定，登记项目后点「共享我的智能体」。
              </p>
            </div>
          )
        )}
      </section>
    </>
  )
}
function Publish({
  home,
  team,
  run,
  busy,
  done,
}: {
  home: Home
  team: Team
  run: Run
  busy: boolean
  done: () => void
}) {
  const folders = home.devices
    .filter((d) => d.online && !d.paused && d.enabled && d.teamSharing)
    .flatMap((d) =>
      d.workspaces.filter((w) => !w.missing).map((w) => ({ d, w, key: d.id + '/' + w.id })),
    )
  const [key, pick] = useState(
    () => folders.find((x) => x.w.id === home.local?.workspaceId)?.key ?? folders[0]?.key ?? '',
  )
  const selected = key ? folders.find((x) => x.key === key) : folders[0]
  const [project, setProject] = useState<string>()
  const [agents, select] = useState<string[]>([])
  const [mode, setMode] = useState('peer')
  const { d, w } = selected ?? {}
  const name = project ?? w?.project ?? ''
  const [allowForks, allow] = useState(false)
  const options = (d?.runtimes ?? []).flatMap((r) => {
    const botOptions =
      d?.multiAgent && (r.kind === 'codex' || d.identities)
        ? home.bots.filter((b) => b.agent === r.kind && b.nodeId === d.id && b.workspaceId === w?.id)
        : []
    return [undefined, ...botOptions].map((role) => ({
      ...r,
      key: role ? 'bot:' + role.id : r.kind,
      label: role ? role.name + ' · ' + names[r.kind] : names[r.kind],
      shared: team.targets.some(
        (x) =>
          x.nodeId === d?.id && x.agent === r.kind && x.workspaceId === w?.id && x.botId === role?.id,
      ),
    }))
  })
  const picked = options
    .filter((r) => agents.includes(r.key) && !r.blocked && !r.shared)
    .map((r) => r.key)
  const canFork = d?.multiAgent && options.some((r) => r.kind === 'codex' && picked.includes(r.key))
  return (
    <form
      className="team-publish"
      onSubmit={(e) => {
        e.preventDefault()
        if (!d || !w || !picked.length) return
        void run(async () => {
          await json('/teams/share', {
            teamId: team.id,
            nodeId: d.id,
            workspaceId: w.id,
            project: name,
            mode,
            agents: picked,
            allowForks: !!canFork && allowForks,
          })
          done()
        })
      }}
    >
      <div className="team-folders">
        <h3>选择本机或已绑定的主机</h3>
        <button
          type="button"
          onClick={() =>
            run(async () => {
              await launch('choose')
            })
          }
        >
          <FolderOpen />
          登记本机目录
        </button>
      </div>
      {!folders.length ? (
        <p>
          请先
          <a href="#install" target="_blank" rel="noopener">
            安装或更新桌面助手
          </a>
          ，确认设备在线并在项目目录运行 <code>collab .</code>。
        </p>
      ) : (
        <>
          <div className="team-pair">
            <label>
              主机与目录
              <select
                required
                value={selected?.key ?? ''}
                onChange={(e) => {
                  pick(e.target.value)
                  select([])
                  allow(false)
                  setProject(undefined)
                }}
              >
                <option disabled value="">
                  请选择在线目录
                </option>
                {folders.map(({ key, d, w }) => (
                  <option value={key} key={key}>
                    {d.name} / {w.alias} · {w.project}
                  </option>
                ))}
              </select>
            </label>
            <label>
              团队项目
              <input
                required
                list="team-project-list"
                maxLength={128}
                value={name}
                onChange={(e) => setProject(e.target.value)}
              />
              <datalist id="team-project-list">
                {team.projects.map((p) => (
                  <option value={p} key={p} />
                ))}
              </datalist>
            </label>
          </div>
          <small>同一项目的不同副本填写相同的团队项目名，本机目录名可以不同。</small>
          <div className="team-runtimes">
            {options.map((r) => (
              <label key={r.key}>
                <input
                  type="checkbox"
                  disabled={!!r.blocked || r.shared}
                  checked={picked.includes(r.key)}
                  onChange={(e) =>
                    select(e.target.checked ? [...agents, r.key] : agents.filter((k) => k !== r.key))
                  }
                />
                {r.label} {r.shared ? '已共享' : r.blocked}
              </label>
            ))}
          </div>
          {!options.length && <small>这台电脑没有可用的智能体。请先安装并登录客户端。</small>}
          <label>
            允许团队成员
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="peer">仅交流 · 可选为讨论成员</option>
              <option value="work">交流与派工 · 可担任主控和接收分工</option>
            </select>
          </label>
          {canFork && (
            <label className="grant">
              <input type="checkbox" checked={allowForks} onChange={(e) => allow(e.target.checked)} />
              允许团队在所选 Codex 上创建临时分身
            </label>
          )}
          <p>
            「{team.name}
            」成员都能看到所选目录的别名、主机和智能体。共享目录卡不提供文件浏览。AI
            运行沿用本机客户端的访问权限，可随时撤回共享。
          </p>
          <button className="primary" disabled={busy || !name.trim() || !picked.length}>
            确认共享{picked.length ? ' · ' + picked.length + ' 个智能体' : ''}
          </button>
        </>
      )}
    </form>
  )
}
