import type { RoomEvent, Task } from './index.ts'

export function canReference(message: RoomEvent) {
  return (
    message.actor !== 'system' &&
    !!message.text.trim() &&
    ['goal', 'message', 'comment', 'edited', 'completed', 'result', 'review'].includes(message.kind)
  )
}

export function canEdit(task: Task, message: RoomEvent, viewer: string) {
  return (
    !task.review &&
    !['done', 'stopping', 'cancelled'].includes(task.state) &&
    !message.automated &&
    message.actor === viewer &&
    !task.members.some((m) => m.id === viewer) &&
    (['message', 'comment'].includes(message.kind) ||
      (task.discussion === true && message.kind === 'goal' && !task.parent))
  )
}

export function canRegenerate(task: Task, source: RoomEvent, viewer: string) {
  return task.discussion === true && !task.review && !task.general && canEdit(task, source, viewer)
}
