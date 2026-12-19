import { useState } from 'react'
import {
  Check,
  Download,
  FileCode,
  FileText,
  GitPullRequest,
  MessageSquarePlus,
  RotateCcw,
  X,
} from 'lucide-react'
import {
  findings,
  reviewedPaths,
  verdict,
  type Room,
  type Member,
  type Task,
  type Review,
} from '../../../packages/protocol/index.ts'
import { Learning } from './learning.tsx'
import { type Home, type Act, memberName } from './catalog.ts'
import { Avatar, fileSize } from './ui.tsx'
const who = (m: Member) => [memberName(m), m.sponsor, m.nodeName].filter(Boolean).join(' · ')
const download = (t: Task, id: string) => '/api/tasks/' + t.id + '/files/' + id
type Props = { home: Home; room: Room; owner: string; act: Act; busy: boolean }
export function ReviewRoom({ home, room, owner, act, busy }: Props) {
  const t = room.task,
    r = t.review!,
    mine = t.owner === owner,
    complete = t.state === 'done',
    closed = complete || t.state === 'cancelled' || t.state === 'stopping'
  const all = findings(r)
  const opened = reviewedPaths(r)
  const [tab, switchTab] = useState('检查结果')
  const [question, ask] = useState('')
  const [follow, show] = useState(false)
  const [repair, open] = useState(false)
  const [filter, choose] = useState('全部')
  const visible = all.filter((f) => filter === '全部' || verdict(r, f.id) === filter)
  const locations = [...new Set(visible.map((f) => f.file + ':' + f.line))]
  const ready = t.state === 'review' && r.phase === 'report'
  const finishedTurns = r.turns.filter((x) => x.round === r.round).length
  const title = complete
    ? '已确认检查结果'
    : closed
      ? '评审已停止'
      : t.state === 'waiting'
        ? '有成员需要复核'
        : ready
          ? '检查完成，等待确认'
          : r.phase === 'patch'
            ? '正在生成补丁'
            : r.round === 1
              ? '独立评审中'
              : '交叉复核中'
  const by = (id: string) => who(t.members.find((m) => m.id === id)!)
  function continueReview() {
    if (!question.trim()) return
    void act({ action: 'continue_review', reportId: r.reportId, text: question }).then((ok) => {
      if (ok) {
        ask('')
        show(false)
        switchTab('讨论记录')
        choose('全部')
      }
    })
  }
  return (
    <main className="review-page review-result">
      <div className="review-inner">
        {complete && <Learning home={home} taskId={t.id} />}
        <section className="review-card review-summary">
          <header className="review-header">
            <div>
              <small>
                {t.project} · {t.members.length} 位评审 · 第 {r.round} / {r.total} 轮
              </small>
              <h2>{title}</h2>
            </div>
            <div className="review-actions">
              {r.reportId && (
                <a href={download(t, r.reportId)} download>
                  <Download />
                  下载报告
                </a>
              )}
              {r.patch?.artifactId && (
                <a href={download(t, r.patch.artifactId)} download>
                  <GitPullRequest />
                  下载补丁
                </a>
              )}
              {mine && !closed && (
                <button
                  className="plain danger"
                  disabled={busy}
                  onClick={() => confirm('停止这个评审？') && act({ action: 'cancel' })}
                >
                  取消评审
                </button>
              )}
            </div>
          </header>
          {r.project && (
            <div className="review-coverage">
              <FileCode />
              整个项目 · {r.project.label} · 已索引 {r.project.count.toLocaleString('zh-CN')} 个文本文件
              · 已查阅 {opened.length} 个文件
            </div>
          )}
          <div className="review-progress">
            {Array.from({ length: r.total }, (_, i) => (
              <span
                key={i}
                className={
                  i < r.round - 1 || (i === r.round - 1 && finishedTurns === t.members.length)
                    ? 'past'
                    : i === r.round - 1
                      ? 'current'
                      : ''
                }
              >
                {i === 0 ? '独立评审' : '交叉 ' + i}
              </span>
            ))}
          </div>
          <div className="review-participants">
            {t.members.map((m) => {
              const pending = r.pending.find((p) => p.memberId === m.id)
              const done = r.turns.some((x) => x.round === r.round && x.memberId === m.id)
              return (
                <div key={m.id}>
                  <Avatar m={m} />
                  <div>
                    <b>{memberName(m)}</b>
                    <small>
                      {m.sponsor} {m.nodeName}
                      {r.project && pending?.reads?.length
                        ? ' · 已读 ' + new Set(pending.reads.map((f) => f.path)).size + ' 个文件'
                        : ''}
                    </small>
                  </div>
                  <span className={pending?.error ? 'danger' : pending ? 'working' : 'done'}>
                    {pending?.error ? '待重试' : pending ? '检查中' : done ? '已提交' : '未完成'}
                  </span>
                </div>
              )
            })}
          </div>
          {r.pending
            .filter((p) => p.error)
            .map((p) => (
              <p className="danger" key={p.memberId}>
                {by(p.memberId)} · {p.error}
              </p>
            ))}
          {mine && t.state === 'waiting' && (
            <div className="review-actions">
              {r.phase === 'patch' && (
                <button disabled={busy} onClick={() => act({ action: 'discard_fix' })}>
                  返回报告
                </button>
              )}
              <button
                disabled={busy || r.pending.some((p) => !p.error)}
                onClick={() => act({ action: 'retry_review' })}
              >
                <RotateCcw />
                仅重试未完成项
              </button>
            </div>
          )}
          {mine && ready && (
            <div className="review-actions review-end">
              <button onClick={() => show(!follow)}>
                <MessageSquarePlus />
                再追问一轮
              </button>
              {all.some((x) => !/\.(patch|diff)$/i.test(x.file)) && (
                <button onClick={() => open(true)}>
                  <GitPullRequest />
                  生成修复补丁
                </button>
              )}
              <button
                disabled={busy}
                className="primary"
                onClick={() => act({ action: 'accept', artifacts: t.proposal?.artifacts })}
              >
                <Check />
                确认检查结果
              </button>
            </div>
          )}
          {mine && ready && follow && (
            <div className="question">
              <label>
                要求所有评审者重新核对
                <textarea
                  maxLength={1500}
                  rows={2}
                  placeholder="例如，能否给出能触发第一个问题的最小输入？"
                  value={question}
                  onChange={(e) => ask(e.target.value)}
                />
              </label>
              <button className="primary" disabled={busy || !question.trim()} onClick={continueReview}>
                发给所有评审者
              </button>
            </div>
          )}
          {r.patch?.artifactId ? (
            <small>补丁已在原始快照上通过应用检查。未写入任何工作区。</small>
          ) : (
            ready && <small>仅交付检查结果。生成补丁需要发起人单独确认。</small>
          )}
        </section>
        <div className="report-tabs">
          {['检查结果', '讨论记录', '评审材料'].map((label) => (
            <button key={label} onClick={() => switchTab(label)} aria-pressed={label === tab}>
              {label}
            </button>
          ))}
        </div>
        {tab === '检查结果' && (
          <section className="review-card">
            <h2>
              {new Set(all.map((f) => f.file + ':' + f.line)).size} 处代码 · {all.length} 条发现
            </h2>
            <p>
              {ready || complete
                ? '按文件与行号归组。展开可查看每位评审者的依据。'
                : '正在收集本轮意见，当前结果为阶段性记录。'}
            </p>
            <div className="verdict-filters">
              {['全部', '一致认可', '有分歧', '待核实', '一致反驳'].map((key) => (
                <button aria-pressed={filter === key} key={key} onClick={() => choose(key)}>
                  {key}{' '}
                  {key === '全部' ? all.length : all.filter((x) => verdict(r, x.id) === key).length}
                </button>
              ))}
            </div>
            {locations.map((location) => {
              const items = visible.filter((f) => f.file + ':' + f.line === location)
              return (
                <section className="review-location" key={location}>
                  <h3>
                    <FileCode />
                    {location}
                  </h3>
                  <pre>
                    <code>{items[0].excerpt || '（空行）'}</code>
                  </pre>
                  {items.map((f) => (
                    <details key={f.id} className="review-finding" open={items[0] === f}>
                      <summary>
                        <em data-level={f.severity}>{f.severity}</em>
                        <strong>{f.title}</strong>
                        <span>{verdict(r, f.id)}</span>
                      </summary>
                      <small>
                        {f.id} · 第 {f.round} 轮 · {by(f.memberId)}
                      </small>
                      <dl>
                        <dt>证据</dt>
                        <dd>{f.evidence}</dd>
                        <dt>改进建议</dt>
                        <dd>{f.suggestion}</dd>
                        <dt>复验方法</dt>
                        <dd>{f.verify}</dd>
                      </dl>
                      {r.turns.map((turn) => {
                        const c = turn.checks.find((c) => c.id === f.id)
                        return c ? (
                          <div className="review-vote" key={turn.round + turn.memberId}>
                            <small>
                              第 {turn.round} 轮 · {by(turn.memberId)}
                            </small>
                            <b>{c.vote}</b> {c.reason}
                          </div>
                        ) : null
                      })}
                    </details>
                  ))}
                </section>
              )
            })}
            {!locations.length && (
              <p>
                {all.length
                  ? '没有匹配的发现。'
                  : ready || complete
                    ? '未报告可定位的缺陷。可查看讨论记录中的判断依据。'
                    : '请等待评审者提交检查结果。'}
              </p>
            )}
          </section>
        )}
        {tab === '讨论记录' && (
          <section className="review-card">
            {Array.from({ length: r.round }, (_, i) => i + 1).map((n) => (
              <section key={n} className="review-thread">
                <h3>{n === 1 ? '第 1 轮 · 独立评审' : '第 ' + n + ' 轮 · 交叉复核'}</h3>
                {r.questions
                  .filter((q) => q.round === n)
                  .map((q) => (
                    <p className="ask-user" key={n}>
                      发起人追问 · {q.text}
                    </p>
                  ))}
                {r.turns
                  .filter((a) => a.round === n)
                  .map((turn) => (
                    <div className="review-turn" key={turn.memberId}>
                      <Avatar m={t.members.find((m) => m.id === turn.memberId)} />
                      <div>
                        <b>{by(turn.memberId)}</b>
                        <p>{turn.summary}</p>
                        {turn.findings.map((f) => (
                          <p key={f.id}>
                            {f.id} · {f.title}
                          </p>
                        ))}
                        {turn.checks.map((c) => (
                          <p key={c.id}>
                            {c.id} · {c.vote} · {c.reason}
                          </p>
                        ))}
                        {turn.questions.map((q, i) => (
                          <p className="review-ask" key={i}>
                            @{by(t.members[q.to - 1].id)}　{q.text}
                          </p>
                        ))}
                      </div>
                    </div>
                  ))}
              </section>
            ))}
          </section>
        )}
        {tab === '评审材料' && (
          <section className="review-card">
            <h2>评审目标</h2>
            <p>{t.goal}</p>
            {r.sourceTask && <a href={'#' + r.sourceTask}>返回来源任务</a>}
            <h3>快照</h3>
            <code>{r.digest}</code>
            {r.project && (
              <>
                <p>
                  {r.project.label} ·{' '}
                  {r.project.base ? 'Git ' + r.project.base.slice(0, 10) : '普通目录'}
                  {r.project.dirty ? ' · 含未提交改动' : ''}
                </p>
                <p>
                  已索引 {r.project.count} 个文本文件，合计 {fileSize(r.project.bytes)}
                  。下方只统计评审者实际调取的原文，搜索命中不计入。
                </p>
                <h3>查阅范围 · {opened.length} 个文件</h3>
                {r.turns.map((turn) => (
                  <details key={turn.round + turn.memberId} className="review-reads">
                    <summary>
                      第 {turn.round} 轮 · {by(turn.memberId)} ·{' '}
                      {new Set(turn.reads?.map((f) => f.path)).size} 个文件
                    </summary>
                    {turn.reads?.map((f, i) => (
                      <code key={i}>
                        {f.path} · L{f.start}–{f.end}
                      </code>
                    ))}
                  </details>
                ))}
                {!!r.files.length && <h3>补丁关联原文</h3>}
              </>
            )}
            {r.files.map((f) => (
              <div className="selected-source" key={f.path}>
                <FileCode />
                <b>{f.path}</b>
                <small>{f.lines} 行</small>
                <a download href={download(t, f.id)}>
                  下载
                </a>
              </div>
            ))}
            {t.members.some((m) => m.nativeSkills?.length) && <h3>原生技能 · 只读参考</h3>}
            {t.members.map((m) =>
              m.nativeSkills?.map((x) => (
                <p key={m.id + x.id}>
                  {who(m)} · {x.label} · {x.id.slice(0, 8)}
                </p>
              )),
            )}
            {!!t.skills?.length && <h3>已使用的技能</h3>}
            {t.skills?.map((x) => (
              <details key={x.id}>
                <summary>
                  {x.name} · v{x.version}
                </summary>
                <p>{x.instructions}</p>
              </details>
            ))}
            <h3>历次交付</h3>
            {t.artifacts
              .filter((f) => f.kind !== 'file')
              .map((f) => (
                <div className="selected-source" key={f.id}>
                  <FileText />
                  <b>{f.name}</b>
                  <small>{f.sha256.slice(0, 10)}</small>
                  <a download href={download(t, f.id)}>
                    下载
                  </a>
                </div>
              ))}
          </section>
        )}
      </div>
      {repair && ready && mine && (
        <RepairDialog review={r} members={t.members} act={act} busy={busy} close={() => open(false)} />
      )}
    </main>
  )
}

function RepairDialog({
  review: r,
  members,
  act,
  busy,
  close,
}: {
  review: Review
  members: Member[]
  act: Act
  busy: boolean
  close: () => void
}) {
  const [memberId, assign] = useState(members[0].id)
  const [ids, pick] = useState<string[]>([])
  const [text, write] = useState('')
  return (
    <div className="modal">
      <div className="repair-dialog" role="dialog" aria-label="选择修复范围">
        <header>
          <h2>选择修复范围</h2>
          <button className="plain" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </header>
        <p>只生成可下载的补丁。原始项目、分支和工作区保持不变。</p>
        <div className="repair-choices">
          {findings(r)
            .filter((x) => !/\.(patch|diff)$/i.test(x.file))
            .map((f) => (
              <label className="grant" key={f.id}>
                <input
                  type="checkbox"
                  checked={ids.includes(f.id)}
                  onChange={(e) =>
                    pick(e.target.checked ? [...ids, f.id] : ids.filter((id) => id !== f.id))
                  }
                />
                <div>
                  <b>
                    {f.id} · {f.title}
                  </b>
                  <small>
                    {f.file}:{f.line} · {verdict(r, f.id)}
                  </small>
                </div>
              </label>
            ))}
        </div>
        <label>
          生成补丁的成员
          <select value={memberId} onChange={(e) => assign(e.target.value)}>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {who(m)}
              </option>
            ))}
          </select>
        </label>
        <label>
          补充要求
          <textarea
            rows={2}
            maxLength={1500}
            placeholder="可选，例如保留现有接口"
            value={text}
            onChange={(e) => write(e.target.value)}
          />
        </label>
        <button
          className="primary"
          disabled={busy || !ids.length}
          onClick={async () => {
            if (await act({ action: 'review_patch', reportId: r.reportId, issues: ids, memberId, text }))
              close()
          }}
        >
          确认生成补丁
        </button>
      </div>
    </div>
  )
}
