import { Files, Folder, Plus, Search, Settings, SquareTerminal } from 'lucide-react'

import { useT } from '../../lib/i18n'
import { type SidebarTabContribution, sidebarTabLabel } from '../../lib/plugins'
import { sidebarIconIds, useVisibleSidebarIcons } from '../../lib/sidebar/sidebarIcons'
import { useSidebarViews } from '../../lib/sidebar/viewPlacement'
import { useUiStore } from '../../stores/uiStore'
import styles from './SidebarToolbar.module.css'

export function SidebarToolbar({ activeProjectId }: { activeProjectId: string | null }) {
  const t = useT()
  const activeView = useUiStore((s) => s.activeView)
  const setActiveView = useUiStore((s) => s.setActiveView)
  const sidebarTab = useUiStore((s) => s.leftSidebarTab)
  const setSidebarTab = useUiStore((s) => s.setLeftSidebarTab)
  const openModal = useUiStore((s) => s.openModal_)
  const contributedTabs = useSidebarViews('left')

  const openBuiltIn = (tab: 'projects' | 'files') => {
    setSidebarTab(tab)
    setActiveView('workspace')
  }
  type ToolbarView = {
    label: string
    Icon: SidebarTabContribution['icon']
    active: boolean
    open: () => void
  }
  const buttons: Record<string, ToolbarView> = {
    projects: {
      label: t('ui.sidebar.projects'),
      Icon: Folder,
      active: activeView !== 'home' && sidebarTab === 'projects',
      open: () => openBuiltIn('projects'),
    },
    files: {
      label: t('ui.sidebar.files'),
      Icon: Files,
      active: activeView !== 'home' && sidebarTab === 'files',
      open: () => openBuiltIn('files'),
    },
  }
  for (const tab of contributedTabs) {
    buttons[tab.id] = {
      label: sidebarTabLabel(t, tab),
      Icon: tab.icon,
      active: sidebarTab === tab.id,
      open: () => setSidebarTab(tab.id),
    }
  }
  const buttonIds = useVisibleSidebarIcons(
    'left',
    sidebarIconIds(
      'left',
      contributedTabs.map((tab) => tab.id),
    ),
  )

  return (
    <>
      <div className={styles.sidebarToolbar} aria-label={t('ui.sidebar.navigation')}>
        {buttonIds.map((id) => {
          const { label, Icon, active, open } = buttons[id]
          return (
            <button
              key={id}
              type="button"
              aria-label={label}
              title={label}
              className={`${styles.toolbarButton} ${active ? styles.toolbarButtonActive : ''}`}
              onClick={open}
            >
              <Icon size={14} />
            </button>
          )
        })}
        <span className={styles.toolbarSpacer} />
        <button
          type="button"
          className={styles.toolbarButton}
          onClick={() => openModal('findJump')}
          title={t('ui.sidebar.search')}
          aria-label={t('ui.sidebar.search')}
        >
          <Search size={14} />
        </button>
        <button
          type="button"
          className={`${styles.toolbarButton} ${styles.toolbarCreateButton}`}
          onClick={() => openModal('newProject')}
          title={t('ui.sidebar.newProjectTitle', { shortcut: 'Ctrl+Alt+P' })}
          aria-label={t('ui.sidebar.newProject')}
        >
          <Plus size={15} />
        </button>
        <button
          type="button"
          className={styles.toolbarButton}
          onClick={() => openModal('preferences')}
          title={t('profile.preferences')}
          aria-label={t('profile.preferences')}
        >
          <Settings size={14} />
        </button>
      </div>
      <button
        type="button"
        className={styles.newAgentButton}
        onClick={() => {
          if (activeProjectId) {
            openModal('newTerminal', { projectId: activeProjectId })
          } else {
            openModal('newProject')
          }
        }}
        title={`${t('ui.sidebar.newAgent')}  Ctrl+T`}
      >
        <SquareTerminal size={14} className={styles.newAgentIcon} />
        <span>{t('ui.sidebar.newAgent')}</span>
        <kbd>Ctrl+T</kbd>
      </button>
    </>
  )
}
