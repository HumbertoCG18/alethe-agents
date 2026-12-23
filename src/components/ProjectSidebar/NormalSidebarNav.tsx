import { Folder, FolderPlus, Grid3x3, Plus, Search } from 'lucide-react'

import { useT } from '../../lib/i18n'
import { type SidebarTabContribution, sidebarTabLabel } from '../../lib/plugins'
import { sidebarIconIds, useVisibleSidebarIcons } from '../../lib/sidebar/sidebarIcons'
import { type useSidebarViews } from '../../lib/sidebar/viewPlacement'
import { type useUiStore } from '../../stores/uiStore'
import styles from './NormalProjectSidebar.module.css'

type UiState = ReturnType<typeof useUiStore.getState>

type NormalSidebarNavProps = {
  sidebarTab: UiState['leftSidebarTab']
  setSidebarTab: UiState['setLeftSidebarTab']
  setActiveView: UiState['setActiveView']
  keepHome: boolean
  contributedTabs: ReturnType<typeof useSidebarViews>
  openModal: UiState['openModal_']
}

/** Tab strip, quick search and the projects header of the normal sidebar layout. */
export function NormalSidebarNav({
  sidebarTab,
  setSidebarTab,
  setActiveView,
  keepHome,
  contributedTabs,
  openModal,
}: NormalSidebarNavProps) {
  const t = useT()

  const openBuiltIn = (tab: 'projects' | 'files') => {
    setSidebarTab(tab)
    if (!keepHome) setActiveView('workspace')
  }
  type Tab = { label: string; Icon: SidebarTabContribution['icon']; open: () => void }
  const tabs: Record<string, Tab> = {
    projects: {
      label: t('ui.sidebar.projects'),
      Icon: Grid3x3,
      open: () => openBuiltIn('projects'),
    },
    files: { label: t('ui.sidebar.files'), Icon: Folder, open: () => openBuiltIn('files') },
  }
  for (const tab of contributedTabs) {
    tabs[tab.id] = {
      label: sidebarTabLabel(t, tab),
      Icon: tab.icon,
      open: () => setSidebarTab(tab.id),
    }
  }
  const tabIds = useVisibleSidebarIcons(
    'left',
    sidebarIconIds(
      'left',
      contributedTabs.map((tab) => tab.id),
    ),
  )

  return (
    <>
      <div className={styles.sidebarTabs} role="tablist" aria-label={t('ui.sidebar.navigation')}>
        {tabIds.map((id) => {
          const { label, Icon, open } = tabs[id]
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={sidebarTab === id}
              aria-label={label}
              title={label}
              className={`${styles.sidebarTab} ${sidebarTab === id ? styles.sidebarTabActive : ''}`}
              onClick={open}
            >
              <Icon size={14} />
              <span>{label}</span>
            </button>
          )
        })}
      </div>

      {
        <div className={styles.quickNavList}>
          <button
            type="button"
            className={styles.quickNavItem}
            onClick={() => openModal('findJump')}
            title={t('ui.sidebar.search')}
          >
            <Search size={15} className={styles.quickNavIcon} />
            <span>{t('ui.sidebar.search')}</span>
          </button>
        </div>
      }

      {sidebarTab === 'projects' ? (
        <header className={styles.header}>
          <span className={styles.title}>{t('ui.sidebar.projects')}</span>
          <div className={styles.headerActions}>
            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => openModal('newGroup')}
              title={t('ui.sidebar.newGroupTitle', {
                shortcut: 'Ctrl+Shift+G',
              })}
              aria-label={t('ui.sidebar.newGroup')}
            >
              <FolderPlus size={14} />
            </button>
            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => openModal('newProject')}
              title={t('ui.sidebar.newProjectTitle', {
                shortcut: 'Ctrl+Alt+P',
              })}
              aria-label={t('ui.sidebar.newProject')}
            >
              <Plus size={14} />
            </button>
          </div>
        </header>
      ) : null}
    </>
  )
}
