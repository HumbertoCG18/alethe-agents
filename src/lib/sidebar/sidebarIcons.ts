import { useProjectsStore } from '../../stores/projectsStore'
import type { SidebarSide } from '../plugins'
import type { Preferences } from '../types'

type SidebarIconPrefs = Preferences['sidebarIcons']

/** Projects and Markdown are where each bar falls back, so they can't be hidden. */
export const LOCKED_SIDEBAR_ICONS: ReadonlySet<string> = new Set(['projects', 'markdown'])

/** A bar's icons in default order: its built-in views around the contributed views placed in it. */
export function sidebarIconIds(
  side: SidebarSide,
  contributed: readonly string[],
  shown: { gsdSync?: boolean; mcp?: boolean; prs?: boolean; agents?: boolean } = {},
): string[] {
  if (side === 'left') return ['projects', 'files', ...contributed]
  return [
    'markdown',
    ...(shown.gsdSync ? ['gsdSync'] : []),
    ...contributed,
    ...(shown.mcp ? ['mcp'] : []),
    ...(shown.prs ? ['prs'] : []),
    ...(shown.agents ? ['agents'] : []),
    'plugins',
  ]
}

/** The ids the bars draw themselves, the chat tab included. */
const BUILT_IN_ICONS: ReadonlySet<string> = new Set([
  'chat',
  ...sidebarIconIds('left', []),
  ...sidebarIconIds('right', [], { gsdSync: true, mcp: true, prs: true, agents: true }),
])

/** The contributed views without those that take a built-in id: the built-in one wins. */
export function contributedSidebarViews<View extends { id: string }>(
  views: readonly View[],
): View[] {
  return views.filter((view) => !BUILT_IN_ICONS.has(view.id))
}

/**
 * `ids`, a bar's icons in default order, in the `saved` order. An icon the saved order does not
 * know yet, such as a newly added view, goes right after its default predecessor.
 */
export function arrangeSidebarIcons(ids: readonly string[], saved: readonly string[]): string[] {
  const order = [...new Set(saved)].filter((id) => ids.includes(id))
  ids.forEach((id, index) => {
    if (order.includes(id)) return
    const before = ids
      .slice(0, index)
      .reverse()
      .find((previous) => order.includes(previous))
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, id)
  })
  return order
}

/**
 * The order to save after the bar's `visible` icons were reordered. Saved ids the bar does not
 * show now (a disabled feature, an absent plugin) stay, each after the neighbor it had.
 */
export function reorderSidebarIcons(
  saved: readonly string[],
  visible: readonly string[],
): string[] {
  return arrangeSidebarIcons([...new Set([...saved, ...visible])], visible)
}

/** The setting with every list present, whatever shape was stored or synced. */
export function sidebarIconPrefs(raw: Partial<SidebarIconPrefs> | undefined): SidebarIconPrefs {
  const list = (value: unknown) =>
    Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  return { left: list(raw?.left), right: list(raw?.right), hidden: list(raw?.hidden) }
}

export function sidebarIconHidden(
  id: string,
  prefs: Partial<SidebarIconPrefs> | undefined,
): boolean {
  return !LOCKED_SIDEBAR_ICONS.has(id) && sidebarIconPrefs(prefs).hidden.includes(id)
}

/** What a bar shows of `ids`: arranged as the user saved it, hidden icons left out. */
export function visibleSidebarIcons(
  side: SidebarSide,
  ids: readonly string[],
  raw: Partial<SidebarIconPrefs> | undefined,
): string[] {
  const prefs = sidebarIconPrefs(raw)
  return arrangeSidebarIcons(ids, prefs[side]).filter((id) => !sidebarIconHidden(id, prefs))
}

export function useVisibleSidebarIcons(side: SidebarSide, ids: readonly string[]): string[] {
  const prefs = useProjectsStore((state) => state.preferences.sidebarIcons)
  return visibleSidebarIcons(side, ids, prefs)
}
