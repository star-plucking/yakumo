import {
  agents,
  type Device,
  type NativeSkill,
  type NativeRef,
} from '../../../packages/protocol/index.ts'
import { str, strings, check } from './store.ts'

export function catalogFor(d: Device, items: unknown): NativeSkill[] {
  check(Array.isArray(items), '无效技能目录')
  const ids = new Set<string>()
  return items.map((item) => {
    const { id, workspaceId, provider, source } = item
    check(
      typeof id === 'string' &&
        /^[a-f0-9]{64}$/.test(id) &&
        !ids.has(id) &&
        d.workspaces.some((w) => w.id === workspaceId) &&
        (provider === 'common' || agents.includes(provider)) &&
        ['project', 'plugin', 'user', 'system'].includes(source),
      '无效的本机技能',
    )
    ids.add(id)
    const name = str(item.name, 160),
      label = str(item.label, 160)
    check(!/[\\/\x00-\x1f]/.test(name + label), '无效的本机技能名称')
    return { id, workspaceId, name, label, provider, source }
  })
}
export function nativeSelection(d: Device, workspaceId: string, ids: unknown): NativeRef[] | undefined {
  if (ids === undefined) return
  const list = strings(ids)
  if (!list.length) return
  return list.map((id) => {
    const item = d.nativeSkills?.find((x) => x.id === id && x.workspaceId === workspaceId)
    check(
      item && d.enabled && d.chatPermissions,
      '原生技能已变化或不属于这个工作区，请刷新后重新选择',
      409,
    )
    return { id: item.id, name: item.name, label: item.label }
  })
}
