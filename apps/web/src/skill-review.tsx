import { Download, FileCode, History, Monitor } from 'lucide-react'
import type { Room } from '../../../packages/protocol/index.ts'
import { reviewPhase } from '../../../packages/protocol/skill-review.ts'
import { names } from './catalog.ts'
import { MessageBody } from './message-actions.tsx'
import './skill-review.css'

export function SkillReviewRoom({ room }: { room: Room }) {
  const { task, events } = room
  const r = task.skillReview!
  const file = task.artifacts.find((f) => f.kind === 'report')
  const complete = r.opinions.filter(Boolean).length
  return (
    <main className="review-page review-result">
      <div className="review-inner yk-sr">
        <section className="review-card">
          <header className="review-header">
            <div>
              <small>Skill 联审 · {task.project} · 仅自己可见</small>
              <h2 aria-live="polite">{reviewPhase(r)}</h2>
            </div>
            {file && (
              <div className="review-actions">
                <a download href={'/api/tasks/' + task.id + '/files/' + file.id}>
                  <Download />
                  下载报告
                </a>
              </div>
            )}
          </header>
          <strong>{task.goal}</strong>
          {task.criteria && <p>{task.criteria}</p>}
          <div className="review-progress">
            {['独立评审', '交叉复核', '报告'].map((label, i) => {
              const current = r.phase === 'done' ? 3 : complete === r.agents.length ? 1 : 0
              return (
                <span key={label} className={i < current ? 'past' : i === current ? 'current' : ''}>
                  {label}
                </span>
              )
            })}
          </div>
          <div className="review-participants">
            {r.agents.map((agent, i) => (
              <div key={i}>
                <Monitor />
                <div>
                  <b>{names[agent]}</b>
                  <br />
                  {r.targets?.[i]?.name ?? r.nodeName}
                </div>
                <span>
                  {r.opinions[i]
                    ? r.opinions[i]!.length + ' 条发现'
                    : r.phase === 'failed'
                      ? '未完成'
                      : '评审中'}
                </span>
              </div>
            ))}
          </div>
          {r.stale && <p className="danger">旧快照 · 上次核对时仓库已变化，报告只适用于原差异。</p>}
          {r.errors.map((e, i) => (
            <p key={i} className="danger">
              {e}
            </p>
          ))}
          {r.phase === 'failed' && <p>确认改动未变后，在原客户端发送「重试 Yakumo 联审 {task.id}」。</p>}
          <details>
            <summary>
              <FileCode /> {r.paths.length} 个文件 · 基线 {r.base.slice(0, 10)} · {r.nodeName}
            </summary>
            <p>
              联审 ID · {task.id}
              <br />
              快照 SHA-256 · {r.digest}
              <br />
              开始于 {new Date(r.started).toLocaleString('zh-CN')} · 第 {r.attempt} 次执行
            </p>
            {r.paths.map((p) => (
              <code key={p}>{p}</code>
            ))}
          </details>
        </section>
        {r.report && (
          <section className="review-card yk-sr-report">
            <h2>交叉复核报告</h2>
            <MessageBody text={r.report} />
          </section>
        )}
        <section className="review-card">
          {r.exchanges?.map((row, k) => (
            <details key={k}>
              <summary>
                第 {k + 2} 轮交叉评审 · {row.filter(Boolean).length}/{r.agents.length}
              </summary>
              {row.map((opinion, i) => (
                <div key={i}>
                  <h3>
                    #{i + 1} {names[r.agents[i]]}
                  </h3>
                  {opinion ? <MessageBody text={opinion} /> : '尚未收到意见'}
                </div>
              ))}
            </details>
          ))}
          <h2>独立意见</h2>
          {r.agents.map((a, i) => (
            <details key={i} open={!r.report}>
              <summary>
                {i + 1} · {names[a]} · {r.targets?.[i]?.name ?? r.nodeName}
              </summary>
              {r.opinions[i]?.map((x, j) => (
                <div className="review-finding" key={j}>
                  <code>{x.location}</code>
                  <h4>{x.title}</h4>
                  <p>{x.reason}</p>
                </div>
              ))}
              {!r.opinions[i]?.length && <p>{r.opinions[i] ? '未发现明确问题' : '尚未收到意见'}</p>}
            </details>
          ))}
        </section>
        <section className="review-card">
          <header>
            <History />
            <h2>执行记录</h2>
          </header>
          {events
            .filter((e) => e.kind !== 'goal')
            .map((e) => (
              <p key={e.seq}>
                {new Date(e.time).toLocaleTimeString('zh-CN')} · 第 {e.revision} 次 · {e.text}
              </p>
            ))}
        </section>
      </div>
    </main>
  )
}
