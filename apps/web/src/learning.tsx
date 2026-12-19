import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, Blocks, X } from 'lucide-react'
import type { LearningView } from '../../../packages/protocol/learning.ts'
import type { Home } from './catalog.ts'
import { api } from './ui.tsx'
import './learning.css'

type Props = { home: Home; taskId?: string; project?: string; scope?: string }
const status = { pending: '待确认', published: '已入库', rejected: '已拒绝', withdrawn: '已撤回' }
const availability = {
  changed: '库中已有新版',
  removed: '已从库中删除',
  disabled: '已停用',
  current: '已入库',
}

function Candidate({ item, home, refresh }: { item: LearningView; home: Home; refresh: () => void }) {
  const [name, rename] = useState(item.name)
  const [body, edit] = useState(item.body)
  const [summary, describe] = useState(item.summary)
  const [error, report] = useState('')
  const [busy, lock] = useState(false)
  const pending = item.status === 'pending'
  const skill = item.kind === 'skill'
  const scope = item.teamId ? home.teams.find((t) => t.id === item.teamId)?.name : '个人'
  const valid = !busy && !!name.trim() && !!body.trim()
  async function decide(action: string) {
    lock(true)
    report('')
    try {
      await api('/learning', { id: item.id, version: item.version, action, name, body, summary })
      refresh()
    } catch (e) {
      report((e as Error).message)
    } finally {
      lock(false)
    }
  }
  return (
    <details className="candidate">
      <summary>
        {skill ? <Blocks /> : <BookOpen />}
        <span>
          <b>
            {skill ? '技能' : '记忆'} · {item.name}
          </b>
          <small>
            {scope} / {item.project} · {item.owner} · {new Date(item.createdAt).toLocaleDateString()}
          </small>
        </span>
        <span className={pending ? 'pending' : ''}>
          {item.availability ? availability[item.availability] : status[item.status]}
        </span>
      </summary>
      <div className="candidate-body">
        <small>
          <a href={'#' + item.taskId}>
            原会话 · 第 {item.revision} 版 #{item.seq}
          </a>{' '}
          · 候选 v{item.version}
          {item.reviewedBy && ' · ' + item.reviewedBy + ' 更新'}
        </small>
        <div className="candidate-evidence">
          {item.evidence.map((note, i) => (
            <span key={i}>{note}</span>
          ))}
        </div>
        {pending && item.canPublish ? (
          <>
            <label>
              {skill ? '技能名称' : '记忆标题'}
              <input value={name} onChange={(e) => rename(e.target.value)} maxLength={skill ? 60 : 80} />
            </label>
            {skill && (
              <label>
                适用场景
                <input value={summary} onChange={(e) => describe(e.target.value)} maxLength={200} />
              </label>
            )}
            <label>
              {skill ? '复用方法' : '项目共识'}
              <textarea
                rows={skill ? 6 : 4}
                value={body}
                onChange={(e) => edit(e.target.value)}
                maxLength={skill ? 6000 : 1500}
                placeholder="没有提取到明确结论，请补充共识和适用条件。"
              />
            </label>
            <small>
              {skill
                ? item.teamId
                  ? '启用后团队成员均可选用。'
                  : '启用后仅自己可选用。'
                : '确认后，能访问此项目记忆的成员和 AI 可使用这条共识。'}
            </small>
            <div className="review-actions">
              <button type="button" disabled={busy} className="plain" onClick={() => decide('reject')}>
                拒绝
              </button>
              <button type="button" disabled={!valid} onClick={() => decide('save')}>
                保存草稿
              </button>
              <button
                type="button"
                disabled={!valid}
                className="primary"
                onClick={() => decide('publish')}
              >
                {skill ? '启用技能' : '写入项目记忆'}
              </button>
            </div>
          </>
        ) : (
          <>
            {skill && <small>{summary}</small>}
            <p>{body}</p>
            {!item.canPublish && pending && <small>由团队创建者确认后启用。</small>}
            {item.canPublish && item.availability === 'current' && (
              <button type="button" disabled={busy} onClick={() => decide('withdraw')}>
                撤回{skill ? '技能' : '记忆'}
              </button>
            )}
            {item.canPublish && (item.status === 'rejected' || item.status === 'withdrawn') && (
              <button type="button" disabled={busy} onClick={() => decide('reopen')}>
                重新审阅
              </button>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </details>
  )
}

export function Learning({ home, taskId, project, scope }: Props) {
  const inline = !taskId && !project
  const [open, toggle] = useState(inline)
  const [entries, update] = useState<LearningView[]>()
  const [history, showAll] = useState(false)
  const [error, report] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (!open && !taskId) return
    let active = true
    api<LearningView[]>('/learning').then(
      (rows) => {
        if (active) {
          update(
            rows.filter(
              (e) =>
                (!taskId || e.taskId === taskId) &&
                (!project || (e.project === project && (e.teamId ?? e.owner) === scope)),
            ),
          )
          report('')
        }
      },
      (err) => {
        if (active) report(err.message)
      },
    )
    return () => {
      active = false
    }
  }, [taskId, home, open, project, scope, revision])
  const pending = entries?.filter((e) => e.status === 'pending') ?? []
  const list = history || !pending.length ? entries : pending
  const content = (
    <div className="learning">
      <div className="review-actions">
        <b>{pending.length} 项待确认</b>
        {entries && entries.length > pending.length && pending.length > 0 && (
          <button type="button" className="link" onClick={() => showAll(!history)}>
            {history ? '只看待确认' : '查看全部 (' + entries.length + ')'}
          </button>
        )}
      </div>
      <small>完成任务、评审或讨论后生成草稿。逐项确认后才会写入项目记忆或技能库。</small>
      {error ? (
        <p role="alert">{error}</p>
      ) : !list ? (
        <p>正在读取…</p>
      ) : !list.length ? (
        <p>还没有可审阅的候选。</p>
      ) : (
        list.map((e) => (
          <Candidate
            key={e.id + '.' + e.version}
            item={e}
            home={home}
            refresh={() => refresh((v) => v + 1)}
          />
        ))
      )}
    </div>
  )
  if (inline) return content
  if (taskId && !entries?.length && !error) return null
  return (
    <>
      <button type="button" className="plain learning-open" onClick={() => toggle(true)}>
        <BookOpen />
        沉淀候选{taskId && !!pending.length && ' · ' + pending.length}
      </button>
      {open &&
        createPortal(
          <div className="modal">
            <div className="learning-modal" role="dialog" aria-label="沉淀候选">
              <header>
                <h2>沉淀候选</h2>
                <button type="button" className="plain" aria-label="关闭" onClick={() => toggle(false)}>
                  <X />
                </button>
              </header>
              {content}
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
