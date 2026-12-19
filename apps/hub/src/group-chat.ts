import { randomUUID } from 'node:crypto'
import { canAsk } from '../../../packages/protocol/index.ts'
import type {
  Device,
  Member,
  Task,
  GroupRequest,
  GroupDecision,
  RoomEvent,
} from '../../../packages/protocol/index.ts'
import { check, str, strings, type Store } from './store.ts'
import { teamMembers, teamTargets, teamPermission } from './teams.ts'
import { people } from './people.ts'
import { coordinate } from './coordination.ts'
import { messageAttachments } from './message-files.ts'
import { replyTo, quotedPrompt } from './message-actions.ts'
import { chatPermissions, type ChatTurn } from './chat-permissions.ts'

type Args = Record<string, unknown>
export function participants(s: Store, t: Task): string[] {
  if (t.teamId) return teamMembers(s, t.teamId)
  return [...new Set([t.owner, ...people(s, t).map((p) => String(p.person))])]
}
export function groupChat(
  s: Store,
  online: (id: string) => boolean,
  devices: (owner: string) => Device[],
  join: (t: Task, a: Args, by?: string) => Member,
  deliver: (t: Task, m: Member, text: string, direct: boolean, turn?: ChatTurn) => void,
  stop: (t: Task, m: Member) => void,
) {
  const permissions = chatPermissions(s, devices, stop)
  function host(t: Task) {
    const mod = t.moderator
    if (!mod || !s.canRead(mod.owner, t)) return
    return devices(mod.owner).find(
      (d) =>
        d.id === mod.nodeId &&
        d.version === mod.version &&
        d.manager === 'dsh' &&
        d.groupRouting &&
        d.online &&
        !d.paused,
    )
  }
  function configure(t: Task, by: string, a: Args) {
    check(
      t.discussion && (by === t.owner || !!t.teamId) && s.canRead(by, t),
      '只能在有权参与的群聊中设置',
      403,
    )
    check(typeof a.enabled === 'boolean', '请选择是否开启群聊大总管')
    if (!a.enabled) {
      check(t.moderator && (t.moderator.owner === by || by === t.owner), '仅提供者或房主可以关闭', 403)
      delete t.moderator
      s.event(t, 'moderation', 'system', by + ' 已关闭群聊大总管')
      return
    }
    check(!t.moderator || t.moderator.owner === by, '群聊已有其他成员提供的大总管', 409)
    const d = devices(by).find((d) => d.manager === 'dsh' && d.online && !d.paused && d.groupRouting)
    check(d, '请先让本人配置大主管的 DeepSeek Harness 设备上线并更新助手', 409)
    const includeShared = !!t.teamId && a.includeShared === true
    if (
      t.moderator?.nodeId === d.id &&
      t.moderator.includeShared === includeShared &&
      t.moderator.version === d.version
    )
      return
    t.moderator = {
      id: randomUUID(),
      owner: by,
      nodeId: d.id,
      version: d.version,
      includeShared,
      pending: [],
    }
    s.event(
      t,
      'moderation',
      'system',
      by + ' 已开启群聊大总管' + (includeShared ? '，可按需邀请同项目已共享的 AI' : '，仅在群内选人'),
    )
  }
  function removeSponsor(t: Task, by: string) {
    s.run('DELETE FROM mentions WHERE person=? AND task=?', by, t.id)
    if (t.moderator?.owner === by) {
      delete t.moderator
      s.event(t, 'moderation', 'system', '提供者已离开，群聊大总管已关闭')
    }
  }
  function available(t: Task, m: Member, by: string) {
    if (!canAsk(t, m, by) || m.binding) return false
    const d = devices(m.sponsor ?? t.owner).find((d) => d.id === m.nodeId && d.online && !d.paused)
    return (
      !!d &&
      (t.teamId
        ? !!teamPermission(s, t, m, d)
        : d.runtimes.some((r) => r.kind === m.agent && !r.blocked))
    )
  }
  function resolveTarget(t: Task, id: string, by: string, auto = false) {
    if (id.startsWith('share:')) {
      check(t.teamId && t.discussion && s.inTeam(by, t.teamId), '仅支持在本团队讨论中点名', 403)
      const target = teamTargets(s, t.teamId, online).find(
        (x) => x.shareId === id.slice(6) && x.project === t.project,
      )
      check(target && !target.blocked, '成员已离线或不属于本项目', 403)
      const size = t.members.length
      const peer = join(t, { ...target }, auto ? undefined : by)
      if (t.members.length > size)
        s.event(
          t,
          'join',
          peer.id,
          (auto ? '群聊大总管' : by) +
            ' 邀请 ' +
            target.owner +
            ' 的 ' +
            (target.botName ?? target.agent) +
            ' 加入讨论',
        )
      return peer
    }
    const member = t.members.find((m) => m.id === id)
    check(member, '找不到成员')
    check(member.binding !== 'retired', '该成员已退出', 409)
    check(canAsk(t, member, by), '没有向你开放这位成员', 403)
    return member
  }
  function distribute(
    t: Task,
    message: RoomEvent,
    members: Member[],
    direct = false,
    once: string[] = [],
  ) {
    const single = t.members.filter((m) => m.binding !== 'retired').length === 1
    const candidates = members
      .filter((m) => !m.binding)
      .map((member) => {
        const allowed =
          !!t.discussion &&
          !message.automated &&
          !message.everyone &&
          !message.discussionOnly &&
          (direct ||
            single ||
            !!t.moderator ||
            member.chatGrant?.inherited === true ||
            message.kind === 'goal')
        const turn = permissions.turn(
          t,
          member,
          message.actor,
          message.seq,
          allowed,
          once.includes(member.id),
          message.nativePicks?.[member.id],
        )
        turn.attachments = message.attachments
        return { member, turn }
      })
    const executors = coordinate(candidates, message, once)
    const writer =
      !t.discussion && !message.everyone && !message.discussionOnly
        ? candidates.find((x) => x.member.role !== 'peer')?.member.id
        : undefined
    const prompt = quotedPrompt(s, t, message.replyTo, message.text)
    for (const { member, turn } of candidates) {
      const assigned = message.parallel?.find((p) => p.id === member.id)
      if (!executors.has(member.id)) delete turn.execution
      if (!t.discussion && member.role !== 'peer' && member.id !== writer) turn.observe = true
      const text = assigned
        ? '以下是多人任务的背景，其他成员的部分不要执行。\n' +
          prompt +
          '\n你只负责这项分工：' +
          assigned.instruction
        : prompt
      deliver(t, member, text, direct, turn)
    }
  }

  function send(t: Task, a: Args, by: string, automated = false) {
    const text = str(a.text)
    const messageId = str(a.messageId, 100)
    if (
      !s.run('INSERT OR IGNORE INTO seen VALUES(?)', 'msg:' + t.id + ':' + by + ':' + messageId).changes
    )
      return
    const ids = a.targets === undefined ? (a.target ? [str(a.target)] : []) : strings(a.targets)
    const all = ids.includes('all')
    const ref = replyTo(s, t, a.replyTo)
    const attachments = messageAttachments(s, t, a, by)
    const plan = {
      executor: a.executor as string | undefined,
      parallel: a.parallel as RoomEvent['parallel'],
    }
    if (a.executor !== undefined || a.parallel !== undefined)
      check(
        t.discussion && ids.length && !all && !automated && !a.discussionOnly,
        '指定执行人或分工时请直接点名',
      )
    const extra = { replyTo: ref, attachments, automated, discussionOnly: a.discussionOnly === true }
    check(!all || ids.length === 1, '@所有人不能和其他点名叠加')
    const once = a.once === undefined ? [] : strings(a.once)
    const picks = (a.nativePicks ?? {}) as Record<string, unknown>
    check(
      !once.length ||
        (t.discussion &&
          !all &&
          !automated &&
          a.discussionOnly !== true &&
          once.every((id) => ids.includes(id) && t.members.some((m) => !m.binding && m.id === id))),
      '仅允许对本条明确点名的 AI 授权',
      403,
    )
    check(
      !Object.keys(picks).length ||
        (t.discussion && !all && Object.keys(picks).every((id) => ids.includes(id))),
      '请先点名使用技能的智能体',
    )
    if (t.discussion && t.awaitingFirstMessage && !automated) {
      t.goal = text
      delete t.awaitingFirstMessage
    }
    if (t.state === 'waiting') t.state = 'working'
    const command =
      !automated && !all && a.discussionOnly !== true && permissions.instruction(t, by, text, ids)
    if (command) {
      check(!attachments?.length && !ref && !plan.parallel && !plan.executor, '大总管权限指令请单独发送')
      if (command.m)
        deliver(
          t,
          command.m,
          command.text,
          true,
          permissions.turn(
            t,
            command.m,
            by,
            command.seq,
            true,
            true,
            permissions.selections(t, command.m, by, picks[command.m.id]),
          ),
        )
      return
    }
    if (!ids.length) {
      if (!t.discussion && by !== t.owner) {
        s.event(t, 'comment', by, text, extra)
        return
      }
      if (t.discussion && t.moderator) {
        const seq = t.seq + 1
        const ready = !!host(t)
        if (ready) t.moderator.pending.push(seq)
        s.event(t, 'message', by, text, extra)
        if (!ready)
          s.event(t, 'route', 'system', '大总管离线，本条未唤醒 AI。可直接 @ 成员。', { sourceSeq: seq })
        return
      }
      const record = s.event(
        t,
        'message',
        by,
        text,
        t.discussion ? extra : { ...extra, target: t.members[0].id },
      )
      if (t.discussion)
        distribute(
          t,
          record,
          t.members.filter((m) => available(t, m, by)),
        )
      else {
        check(t.members[0].agent !== 'action', '请使用运行已登记动作')
        distribute(t, record, [t.members[0]], true)
      }
      return
    }
    const humans = participants(s, t)
    const mentions = all
      ? humans.filter((p) => p !== by)
      : ids.filter((id) => id.startsWith('user:')).map((id) => id.slice(5))
    check(
      mentions.every((p) => p !== by && humans.includes(p)),
      '只能点名房间内的其他用户',
      403,
    )
    const selected = all
      ? t.members.filter((m) => canAsk(t, m, by))
      : ids.filter((id) => !id.startsWith('user:')).map((id) => resolveTarget(t, id, by))
    const agents = [...new Map(selected.map((m) => [m.id, m])).values()]
    const targets = agents.map((m) => m.id)
    function resolved(id: string) {
      const target = agents.find(
        (m) => m.id === id || ('share:' + m.shareId === id && !m.bot?.temporary),
      )
      check(target, '请点名执行成员', 403)
      return target.id
    }
    if (plan.executor !== undefined) plan.executor = resolved(plan.executor)
    if (plan.parallel !== undefined) {
      check(Array.isArray(plan.parallel), '请明确分配并行任务')
      plan.parallel = plan.parallel.map((job) => ({
        id: resolved(job?.id),
        instruction: str(job.instruction, 4000),
      }))
    }
    const nativePicks: RoomEvent['nativePicks'] = {}
    for (const id of Object.keys(picks)) {
      const m = agents.find((m) => m.id === id || ('share:' + m.shareId === id && !m.bot?.temporary))
      check(m, '未选中对应的技能成员')
      const selected = permissions.selections(t, m, by, picks[id])
      if (selected) nativePicks[m.id] = selected
    }
    const record = s.event(t, 'message', by, text, {
      ...extra,
      ...plan,
      nativePicks: Object.keys(nativePicks).length ? nativePicks : undefined,
      targets,
      mentions,
      everyone: all,
      target: targets.length === 1 ? targets[0] : undefined,
    })
    for (const person of mentions) s.run('INSERT INTO mentions VALUES(?,?,?)', person, t.id, t.seq)
    distribute(
      t,
      record,
      agents.filter((m) => !all || available(t, m, by)),
      !all,
      once,
    )
  }

  function candidates(t: Task, by: string) {
    const list = t.members
      .filter((m) => available(t, m, by))
      .map((m) => ({
        id: m.id,
        owner: m.sponsor ?? t.owner,
        agent: String(m.agent),
        name: m.bot?.name ?? m.agent,
        host: m.nodeName,
        duty: m.bot?.duty ?? '',
        joined: true,
        canAttach: !!devices(m.sponsor ?? t.owner).find((d) => d.id === m.nodeId)?.chatFiles,
      }))
    if (t.teamId && t.moderator?.includeShared) {
      for (const x of teamTargets(s, t.teamId, online)) {
        if (
          x.blocked ||
          x.project !== t.project ||
          t.members.some((m) => !m.binding && !m.bot?.temporary && m.shareId === x.shareId)
        )
          continue
        list.push({
          id: 'share:' + x.shareId,
          owner: x.owner,
          agent: x.agent,
          name: x.botName ?? x.agent,
          host: x.nodeName,
          duty: x.botId ? String(s.one('SELECT duty FROM bots WHERE id=?', x.botId)?.duty ?? '') : '',
          joined: false,
          canAttach: !!x.chatFiles,
        })
      }
    }
    return list
  }
  function plan(t: Task) {
    const mod = t.moderator!
    const seq = mod.pending[0]
    const message = s.all<RoomEvent>('SELECT data FROM events WHERE task=? AND seq=?', t.id, seq)[0]
    check(
      message &&
        (message.kind === 'message' || message.kind === 'goal') &&
        s.canRead(message.actor, t) &&
        host(t),
      '群聊授权或大总管状态已变化',
      409,
    )
    const files = message.attachments?.length
    const images = files
      ? t.artifacts.filter((f) => message.attachments?.includes(f.id) && f.mimeType).length
      : undefined
    const choices = candidates(t, message.actor).filter((x) => !files || x.canAttach)
    const history = s
      .all<RoomEvent>(
        `SELECT data FROM events WHERE task=? AND seq<? AND json_extract(data,'$.kind') IN ('message','edited','completed','comment')
      ORDER BY seq DESC LIMIT 10`,
        t.id,
        seq,
      )
      .reverse()
      .map((e) => {
        const m = t.members.find((m) => m.id === e.actor)
        return {
          from: m ? (m.sponsor ?? t.owner) + ' · ' + (m.bot?.name ?? m.agent) : e.actor,
          text: e.text.slice(0, 700),
        }
      })
    const request: GroupRequest = {
      project: t.project,
      topic: t.goal.slice(0, 600),
      history,
      current: { sender: message.actor, text: message.text, files, images },
      candidates: choices.map(({ id, canAttach, ...candidate }, i) => {
        const member = t.members.find((m) => m.id === id)
        const grant = member?.chatGrant
        const own = candidate.owner === message.actor
        const canExecute = !!(
          own &&
          grant &&
          seq > grant.since &&
          !message.discussionOnly &&
          !message.automated
        )
        const device =
          member && (!!t.teamId || candidate.owner === mod.owner)
            ? devices(candidate.owner).find((d) => d.id === member.nodeId)
            : undefined
        const nativeSkills = device?.nativeSkills
          ?.filter((sk) => sk.workspaceId === member!.workspaceId)
          .map((sk) => sk.label)
        return {
          number: i + 1,
          ...candidate,
          canExecute,
          nativeSkills,
          vision: canAttach && ['codex', 'claude', 'antigravity'].includes(candidate.agent),
        }
      }),
    }
    return { request, ids: choices.map((c) => c.id) }
  }
  function finish(snapshot: Task, decision?: GroupDecision, ids: string[] = []) {
    const old = snapshot.moderator!
    const seq = old.pending[0]
    const t = s.load(snapshot.id)
    if (
      t.moderator?.id !== old.id ||
      t.moderator.pending[0] !== seq ||
      !['working', 'waiting'].includes(t.state)
    )
      return
    t.moderator.pending.shift()
    const message = s.all<RoomEvent>('SELECT data FROM events WHERE task=? AND seq=?', t.id, seq)[0]
    if (s.one("SELECT 1 FROM events WHERE task=? AND json_extract(data,'$.editOf')=?", t.id, seq)) {
      s.event(t, 'route', 'system', '选人期间原消息已修订，本次未唤醒 AI。如需处理请重新发送。', {
        sourceSeq: seq,
      })
      return
    }
    if (!decision || !s.canRead(message.actor, t) || !host(t)) {
      s.event(t, 'route', 'system', '大总管未完成选人，本条未自动唤醒 AI。可直接 @ 成员。', {
        sourceSeq: seq,
      })
      return
    }
    check(
      Array.isArray(decision.picks) &&
        decision.picks.every((n) => Number.isInteger(n) && n > 0 && n <= ids.length),
      '无效的选人结果',
    )
    const active = new Set(candidates(t, message.actor).map((c) => c.id))
    const selected = [...new Set(decision.picks.map((n) => ids[n - 1]))].filter((id) => active.has(id))
    const chosen = selected.map((id) => resolveTarget(t, id, message.actor, true))
    const reason = str(decision.note, 240)
    const note = chosen.length
      ? reason
      : decision.picks.length
        ? '候选成员已离线或被撤回，本条未唤醒 AI。'
        : reason
    s.event(t, 'route', 'system', note, { sourceSeq: seq, targets: chosen.map((m) => m.id) })
    distribute(t, message, chosen)
  }
  return { distribute, send, configure, plan, finish, host, removeSponsor, permissions }
}
