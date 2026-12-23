import {
  closestCenter,
  DndContext,
  type Modifier,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  Blocks,
  Bot,
  FileText,
  Folder,
  GitPullRequest,
  Grid3x3,
  GripVertical,
  Plug,
  Sparkles,
} from 'lucide-react'
import type { ReactElement, ReactNode } from 'react'

import { useGsdSyncAvailable } from '../../../../hooks/useGsdSyncSessions'
import { type MessageKey, useT } from '../../../../lib/i18n'
import {
  type SidebarSide,
  type SidebarTabContribution,
  sidebarTabLabel,
} from '../../../../lib/plugins'
import {
  arrangeSidebarIcons,
  LOCKED_SIDEBAR_ICONS,
  reorderSidebarIcons,
  sidebarIconHidden,
  sidebarIconIds,
  sidebarIconPrefs,
} from '../../../../lib/sidebar/sidebarIcons'
import { useSidebarViews } from '../../../../lib/sidebar/viewPlacement'
import { useProjectsStore } from '../../../../stores/projectsStore'
import { IconButton } from '../../../ui/IconButton'
import { Switch } from '../orchestration/rowControls'
import { SettingsSection } from '../primitives'
import styles from './SidebarIconsSettings.module.css'

type Icon = { label: string; Icon: SidebarTabContribution['icon'] }

const BUILT_IN: Record<string, { label: MessageKey; Icon: Icon['Icon'] }> = {
  projects: { label: 'ui.sidebar.projects', Icon: Grid3x3 },
  files: { label: 'ui.sidebar.files', Icon: Folder },
  markdown: { label: 'rightSidebar.markdownTab', Icon: FileText },
  gsdSync: { label: 'rightSidebar.gsdSyncTab', Icon: Sparkles },
  mcp: { label: 'mcp.tab', Icon: Plug },
  prs: { label: 'rightSidebar.prsTab', Icon: GitPullRequest },
  agents: { label: 'rightSidebar.agentsTab', Icon: Bot },
  plugins: { label: 'pluginsTab.title', Icon: Blocks },
}

const DRAG_THRESHOLD_PX = 8

/** A drag stays on the vertical axis. */
const vertical: Modifier = ({ transform }) => ({ ...transform, x: 0 })

/** Shows, hides and orders the icons of both sidebars, one section per bar. */
export function SidebarIconsSettings(): ReactElement {
  const t = useT()
  const prefs = sidebarIconPrefs(useProjectsStore((state) => state.preferences.sidebarIcons))
  const mcp = useProjectsStore((state) => state.preferences.enabledFeatures.mcp)
  const prs = useProjectsStore((state) => state.preferences.enabledFeatures.prs)
  const agents = useProjectsStore((state) => state.preferences.enabledFeatures.agentsPanel)
  const setPreferences = useProjectsStore((state) => state.setPreferences)
  const gsdSync = useGsdSyncAvailable()
  const views = { left: useSidebarViews('left'), right: useSidebarViews('right') }

  const icons: Record<string, Icon> = {}
  for (const [id, { label, Icon }] of Object.entries(BUILT_IN))
    icons[id] = { label: t(label), Icon }
  for (const view of [...views.left, ...views.right]) {
    icons[view.id] = { label: sidebarTabLabel(t, view), Icon: view.icon }
  }
  const save = (next: Partial<typeof prefs>) =>
    setPreferences({ sidebarIcons: { ...prefs, ...next } })
  const toggle = (id: string) =>
    save({
      hidden: prefs.hidden.includes(id)
        ? prefs.hidden.filter((hidden) => hidden !== id)
        : [...prefs.hidden, id],
    })

  const bar = (side: SidebarSide) => {
    const title = t(side === 'left' ? 'prefs.sidebarLeft' : 'prefs.sidebarRight')
    const ids = arrangeSidebarIcons(
      sidebarIconIds(
        side,
        views[side].map((view) => view.id),
        { gsdSync, mcp, prs, agents },
      ),
      prefs[side],
    )
    const reorder = (order: string[]) => save({ [side]: reorderSidebarIcons(prefs[side], order) })
    return (
      <SettingsSection id={`sidebar-${side}`} title={title} description={t('prefs.sidebarDesc')}>
        <SortableList label={title} ids={ids} onReorder={reorder}>
          {ids.map((id) => (
            <IconRow
              key={id}
              id={id}
              icon={icons[id]}
              ids={ids}
              shown={!sidebarIconHidden(id, prefs)}
              onToggle={() => toggle(id)}
              onReorder={reorder}
            />
          ))}
        </SortableList>
      </SettingsSection>
    )
  }

  return (
    <>
      {bar('left')}
      {bar('right')}
    </>
  )
}

/** Puts `id` where `to` is, `to` moving one place towards where `id` was. */
function moved(ids: readonly string[], id: string, to: string): string[] | null {
  const index = ids.indexOf(to)
  if (index < 0 || id === to || !ids.includes(id)) return null
  const next = ids.filter((item) => item !== id)
  next.splice(index, 0, id)
  return next
}

type SortableListProps = {
  label: string
  ids: readonly string[]
  onReorder: (order: string[]) => void
  children: ReactNode
}

/** A press becomes a drag only past the threshold, so a click on the handle stays a click. */
function SortableList({ label, ids, onReorder, children }: SortableListProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: DRAG_THRESHOLD_PX } }),
  )
  return (
    <DndContext
      sensors={sensors}
      modifiers={[vertical]}
      collisionDetection={closestCenter}
      onDragEnd={({ active, over }) => {
        const next = over && moved(ids, String(active.id), String(over.id))
        if (next) onReorder(next)
      }}
    >
      <ul className={styles.list} aria-label={label}>
        {children}
      </ul>
    </DndContext>
  )
}

type IconRowProps = {
  id: string
  icon: Icon
  ids: readonly string[]
  shown: boolean
  onToggle: () => void
  onReorder: (order: string[]) => void
}

/** One icon: its handle (drag, or ArrowUp/ArrowDown), name and switch. */
function IconRow({ id, icon, ids, shown, onToggle, onReorder }: IconRowProps) {
  const t = useT()
  const draggable = useDraggable({ id })
  const droppable = useDroppable({ id })
  const locked = LOCKED_SIDEBAR_ICONS.has(id)
  const { label, Icon } = icon
  return (
    <li
      ref={(node) => {
        draggable.setNodeRef(node)
        droppable.setNodeRef(node)
      }}
      className={styles.row}
      data-dragging={draggable.isDragging || undefined}
      style={
        draggable.transform
          ? { transform: `translate3d(0, ${draggable.transform.y}px, 0)` }
          : undefined
      }
    >
      <IconButton
        type="button"
        size="sm"
        className={styles.grip}
        aria-label={t('prefs.sidebarIconMove', { name: label })}
        title={t('prefs.sidebarIconMoveHint')}
        aria-keyshortcuts="ArrowUp ArrowDown"
        {...draggable.listeners}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
          event.preventDefault()
          const to = ids[ids.indexOf(id) + (event.key === 'ArrowUp' ? -1 : 1)]
          const next = to ? moved(ids, id, to) : null
          if (next) onReorder(next)
        }}
      >
        <GripVertical size={13} />
      </IconButton>
      <Icon size={14} />
      <span>{label}</span>
      <Switch
        checked={shown}
        label={label}
        disabled={locked}
        title={locked ? t('prefs.sidebarIconLocked') : undefined}
        onChange={onToggle}
      />
    </li>
  )
}
