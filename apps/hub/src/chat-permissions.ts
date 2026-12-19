import { randomUUID } from 'node:crypto'
import {
  terminal,
  type Member,
  type Task,
  type Device,
  type NativeRef,
  type ChatExecution,
} from '../../../packages/protocol/index.ts'
import { check, str, type Store } from './store.ts'
import { teamPermission } from './teams.ts'
import { nativeSelection } from './native-skills.ts'

export type ChatTurn = {
  observe?: boolean
  attachments?: string[]
  seq: number
  execution?: ChatExecution
  nativeSkills?: NativeRef[]
}

export const memberTitle = (m: Member) =>
  m.bot?.name ??
  {
    codex: 'Codex',
    antigravity: 'Antigravity',
    claude: 'Claude Code',
    dsh: 'DeepSeek Harness',
    zcode: 'Z Code',
    action: '登记动作',
  }[m.agent]
const label = (m: Member) => memberTitle(m) + ' · ' + m.nodeName

export function chatPermissions(
  s: Store,
  devices: (who: string) => Device[],
  stop: (t: Task, m: Member) => void,
) {
  const defaultOn = (by: string) => !!s.one('SELECT 1 FROM chat_defaults WHERE owner=?', by)
  const active = (t: Task, m: Member) =>
    s
      .runs(t.id)
      .some((r) => r.memberId === m.id && r.execution && !terminal(r.stage) && r.stage !== 'unknown')

  function inherit(t: Task, m: Member) {
    if (
      !t.discussion ||
      m.role !== 'peer' ||
      m.binding ||
      m.chatGrant ||
      m.chatDenied ||
      m.agent === 'action'
    )
      return false
    const by = m.sponsor ?? t.owner
    if (!defaultOn(by)) return false
    const d = devices(by).find((x) => x.id === m.nodeId)
    if (!d?.enabled || !d.chatPermissions || (t.teamId && teamPermission(s, t, m, d)?.mode !== 'work'))
      return false
    m.chatGrant = { id: randomUUID(), since: t.seq, version: d.version, inherited: true }
    return true
  }
  function syncDefaults(by: string, nodeId?: string) {
    const on = defaultOn(by)
    if (nodeId && !on) return
    for (const t of s.visible(by)) {
      if (!t.discussion || !['working', 'waiting'].includes(t.state)) continue
      let changed = false
      for (const m of t.members) {
        if ((m.sponsor ?? t.owner) !== by || m.binding || (nodeId && nodeId !== m.nodeId)) continue
        if (on) {
          if (inherit(t, m)) changed = true
        } else if (m.chatGrant?.inherited) {
          delete m.chatGrant
          m.revokedThrough = t.seq
          changed = true
          if (active(t, m)) stop(t, m)
        }
      }
      if (changed) s.save(t)
    }
  }
  function setDefault(by: string, enabled: unknown) {
    check(typeof enabled === 'boolean', '请选择默认权限')
    s.run(
      enabled
        ? 'INSERT OR IGNORE INTO chat_defaults VALUES(?)'
        : 'DELETE FROM chat_defaults WHERE owner=?',
      by,
    )
    syncDefaults(by)
    return { enabled }
  }
  function own(t: Task, by: string, id: string) {
    const m = t.members.find((x) => x.id === id)
    check(
      t.discussion &&
        m &&
        !m.binding &&
        m.role === 'peer' &&
        m.agent !== 'action' &&
        (m.sponsor ?? t.owner) === by,
      '只有电脑主人能管理本群中自己的托管 AI',
      403,
    )
    return m
  }
  function eligible(t: Task, m: Member, by: string) {
    own(t, by, m.id)
    const d = devices(by).find((d) => d.id === m.nodeId)
    check(d?.online && !d.paused && d.chatPermissions, '请先更新这台电脑的助手、上线并恢复接单', 409)
    check(
      !t.teamId || teamPermission(s, t, m, d)?.mode === 'work',
      '仅交流的团队共享不能执行本机操作',
      403,
    )
    check(
      d.workspaces.some((w) => !w.missing && w.id === m.workspaceId) &&
        d.runtimes.some((r) => r.kind === m.agent && !r.blocked),
      '工作区或客户端不可用',
      409,
    )
    return d
  }
  function update(t: Task, by: string, id: string, enabled: unknown, moderated = false) {
    const m = own(t, by, id)
    check(typeof enabled === 'boolean' || enabled === 'default', '请选择执行权限')
    const follow = enabled === 'default'
    if (follow) enabled = defaultOn(by)
    const via = moderated ? '大总管已按 ' + by + ' 的指令' : by + ' 已'
    if (enabled) {
      const d = eligible(t, m, by)
      delete m.chatDenied
      if (m.chatGrant?.version === d.version) {
        if (follow) m.chatGrant.inherited = true
        s.event(t, 'permission', 'system', label(m) + ' 已有本群执行权限')
        return
      }
      m.chatGrant = {
        id: randomUUID(),
        since: t.seq + 1,
        version: d.version,
        inherited: follow || defaultOn(by),
      }
      s.event(
        t,
        'permission',
        'system',
        via + '允许 ' + label(m) + ' 在本群执行，仅限 ' + by + ' 本人发起',
        { target: m.id },
      )
    } else {
      const running = active(t, m)
      if (follow) delete m.chatDenied
      else m.chatDenied = true
      delete m.chatGrant
      m.revokedThrough = t.seq + 1
      s.event(
        t,
        'permission',
        'system',
        via + '收回 ' + label(m) + ' 的执行权限' + (running ? '，已请求停止' : '，恢复纯讨论'),
        { target: m.id },
      )
      if (running) stop(t, m)
    }
  }

  function selections(t: Task, m: Member, by: string, ids: unknown) {
    if (ids === undefined) return
    check(
      !m.binding && m.agent !== 'action' && ((m.sponsor ?? t.owner) === by || !!(t.teamId && m.shareId)),
      '不能选用未共享的本机技能',
      403,
    )
    const d = devices(m.sponsor ?? t.owner).find((d) => d.id === m.nodeId)
    check(
      d?.online && !d.paused && (!t.teamId || teamPermission(s, t, m, d)),
      '智能体或共享已不可用',
      403,
    )
    return nativeSelection(d, m.workspaceId, ids)
  }

  function turn(
    t: Task,
    m: Member,
    by: string,
    seq: number,
    allowed: boolean,
    once: boolean,
    nativeSkills?: NativeRef[],
  ): ChatTurn {
    let execution: ChatExecution | undefined
    if (once) {
      check(allowed, '本次授权需要直接点名', 403)
      eligible(t, m, by)
      execution = { by, scope: 'once' }
    } else if (allowed && m.chatGrant && seq > m.chatGrant.since && by === (m.sponsor ?? t.owner)) {
      check(eligible(t, m, by).version === m.chatGrant.version, '设备授权已变化，请重新授权', 409)
      execution = { by, scope: 'room', grantId: m.chatGrant.id }
    }
    return { seq, execution, nativeSkills }
  }

  // Parse a whole, explicitly addressed human instruction. Model output never grants access.
  function instruction(t: Task, by: string, text: string, ids: string[]) {
    if (!t.moderator || !t.discussion) return
    const prefix = text.match(/^@?大总管[，,：:\s]+(?:请)?(.+)$/s)
    if (!prefix) return
    const input = prefix[1].trim().replace(/[。！!]$/, '')
    const once = input.match(/^(?:仅本次|本次)(?:允许|授权)\s*(.*?)\s*[：:]\s*(.+)$/s)
    const grant = input.match(/^(?:授权|允许|给)\s*(.*?)\s*(?:在)?本群(?:持续)?执行(?:权限)?$/)
    const remove = input.match(/^(?:撤销|收回|关闭)\s*(.*?)\s*(?:的)?(?:本群)?(?:执行)?权限$/)
    const status = /^(?:查看|列出)(?:本群)?(?:执行)?权限$/.test(input)
    if (!once && !grant && !remove && !status) return
    const mine = t.members.filter(
      (m) => !m.binding && m.role === 'peer' && m.agent !== 'action' && (m.sponsor ?? t.owner) === by,
    )
    if (status) {
      s.event(t, 'message', by, text)
      s.event(
        t,
        'permission',
        'system',
        '大总管 · ' +
          by +
          ' 的本群权限 · ' +
          (mine.map((m) => label(m) + ' ' + (m.chatGrant ? '本群执行' : '纯讨论')).join('，') ||
            '暂无托管 AI'),
      )
      return { handled: true }
    }
    const key = (once || grant || remove)![1].trim().replace(/^@/, '').replace(/\s/g, '').toLowerCase()
    const match = mine.filter((m) => {
      if (ids.length && !(ids.length === 1 && ids[0] === m.id)) return false
      const names = [memberTitle(m), ...(m.bot ? [] : [m.agent])].map((n) =>
        n.replace(/\s/g, '').toLowerCase(),
      )
      const node = m.nodeName.replace(/\s/g, '').toLowerCase()
      return (
        (!key && ids.length === 1) ||
        names.some((n) => [n, node + '的' + n, node + '/' + n].includes(key))
      )
    })
    check(
      match.length === 1,
      '请唯一指定自己电脑上的 AI。同名时可写「开发机的 Codex」，或只 @ 一位成员。',
      403,
    )
    const m = match[0]
    const e = s.event(t, 'message', by, text, { target: m.id, targets: [m.id] })
    if (once) return { handled: true, m, text: str(once[2]), seq: e.seq }
    update(t, by, m.id, !!grant, true)
    return { handled: true }
  }
  return { update, turn, instruction, selections, inherit, defaultOn, setDefault, syncDefaults }
}
