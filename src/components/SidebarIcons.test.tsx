import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Star } from 'lucide-react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sidebarTabContributions } from '../lib/plugins'
import { EMPTY_PROJECTS_FILE, type Preferences } from '../lib/types'
import { useProjectsStore } from '../stores/projectsStore'
import { useUiStore } from '../stores/uiStore'
import { ProjectSidebar } from './ProjectSidebar'
import { RightSidebar } from './RightSidebar'

const stub = vi.hoisted(() => (name: string) => () => <div data-testid={name} />)

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}))
vi.mock('./McpPanel', () => ({ McpPanel: stub('mcp') }))
vi.mock('./PluginsSidebar', () => ({ PluginsSidebar: stub('plugins') }))
vi.mock('./PullRequestsSidebar', () => ({ PullRequestsSidebar: stub('prs') }))
vi.mock('./RightSidebar/AgentsPanel', () => ({ AgentsPanel: stub('agents') }))
vi.mock('./RightSidebar/MarkdownSidebarViewer', () => ({
  MarkdownSidebarViewer: stub('markdown'),
}))
vi.mock('./SidebarNowPlaying', () => ({ SidebarNowPlaying: stub('now-playing') }))
vi.mock('./UserProfile', () => ({ UserProfile: stub('profile') }))
vi.mock('./ProjectSidebar/FileExplorer', () => ({ FileExplorer: stub('files') }))
vi.mock('./ProjectSidebar/SidebarMergePanel', () => ({ SidebarMergePanel: stub('merge') }))
vi.mock('./ProjectSidebar/SidebarUpdate', () => ({ SidebarUpdate: stub('update') }))

function arrange(
  sidebarIcons: Preferences['sidebarIcons'],
  visualStyle: Preferences['visualStyle'] = 'normal',
) {
  useProjectsStore.getState().setPreferences({ sidebarIcons, visualStyle })
}

/** Names of the given controls, in document order. */
const names = (elements: HTMLElement[]) => elements.map((element) => element.textContent)

beforeEach(() => {
  useProjectsStore.setState({ ...structuredClone(EMPTY_PROJECTS_FILE), hydrated: false })
  useUiStore.getState().showMarkdownSidebar()
})
afterEach(cleanup)

describe('sidebar icons in the bars', () => {
  it('keeps the current right bar when nothing was saved', () => {
    render(<RightSidebar />)

    expect(names(screen.getAllByRole('tab'))).toEqual([
      'Markdown',
      'MCP',
      'PRs',
      'Agents',
      'Plugins',
    ])
  })

  it('renders the right bar in the saved order without hidden icons', () => {
    arrange({ left: [], right: ['plugins', 'markdown'], hidden: ['jev', 'mcp'] })
    render(<RightSidebar />)

    expect(names(screen.getAllByRole('tab'))).toEqual(['Plugins', 'Markdown', 'PRs', 'Agents'])
  })

  it('keeps the chat tab first, outside the rule', () => {
    useUiStore.setState({ activeView: 'chat' })
    arrange({ left: [], right: ['plugins', 'markdown'], hidden: ['chat'] })
    try {
      render(<RightSidebar />)
      expect(names(screen.getAllByRole('tab')).slice(1, 3)).toEqual(['Plugins', 'Markdown'])
      expect(screen.getAllByRole('tab')).toHaveLength(6)
    } finally {
      useUiStore.setState({ activeView: 'workspace' })
    }
  })

  it('still shows a hidden view opened without its icon', () => {
    arrange({ left: [], right: [], hidden: ['mcp'] })
    useUiStore.getState().showMcpSidebar()
    render(<RightSidebar />)

    expect(screen.getByTestId('mcp')).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'MCP' })).not.toBeInTheDocument()
  })

  // The minimal projects list draws a tab strip; the sessions list and clean style, a toolbar.
  it.each([
    ['normal', 'minimal', 'tab'],
    ['normal', 'sessions', 'button'],
    ['clean', 'sessions', 'button'],
  ] as const)('orders and hides the %s %s left bar', (visualStyle, sidebarLayout, role) => {
    useProjectsStore.getState().setPreferences({ sidebarLayout })
    arrange({ left: ['files', 'projects'], hidden: [], right: [] }, visualStyle)
    const { unmount } = render(<ProjectSidebar />)
    const files = screen.getByRole(role, { name: 'Files' })
    const projects = screen.getByRole(role, { name: 'Projects' })
    expect(files.compareDocumentPosition(projects) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    unmount()

    arrange({ left: [], right: [], hidden: ['files'] }, visualStyle)
    render(<ProjectSidebar />)
    expect(screen.queryByRole(role, { name: 'Files' })).toBeNull()
    expect(screen.getByRole(role, { name: 'Projects' })).toBeInTheDocument()
  })
})

describe('built-in icons', () => {
  const leftBars = [
    ['normal', 'minimal', 'tab', 'sidebarTab', 'sidebarTabActive'],
    ['normal', 'sessions', 'button', 'toolbarButton', 'toolbarButtonActive'],
    ['clean', 'sessions', 'button', 'toolbarButton', 'toolbarButtonActive'],
  ] as const

  /** The stylesheet names of an element's classes, which reach the DOM as `_name_hash`. */
  const classes = (element: HTMLElement) =>
    [...element.classList].map((name) => name.replace(/^_(.+)_[^_]+$/, '$1'))

  const contribute = (id: string, side: 'left' | 'right') =>
    sidebarTabContributions.add('test', {
      id,
      pluginId: 'test',
      side,
      icon: Star,
      label: 'Impostor',
      component: null,
    })

  beforeEach(() => {
    useUiStore.setState({ activeView: 'workspace', leftSidebarTab: 'projects' })
  })

  it.each(leftBars)(
    'keep their default order, look and action in the %s %s left bar',
    (visualStyle, sidebarLayout, role, button, active) => {
      useProjectsStore.getState().setPreferences({ visualStyle, sidebarLayout })
      useUiStore.setState({ activeView: 'chat' })
      render(<ProjectSidebar />)
      const bar = screen
        .getAllByRole(role)
        .filter((element) => ['Projects', 'Files'].includes(element.title))
      expect(bar.map((element) => element.title)).toStrictEqual(['Projects', 'Files'])
      const [projects, files] = bar
      expect(classes(projects)).toStrictEqual([button, active])
      expect(classes(files)).toStrictEqual([button])

      fireEvent.click(files)
      expect(useUiStore.getState().leftSidebarTab).toBe('files')
      expect(useUiStore.getState().activeView).toBe('workspace')
      expect(classes(files)).toStrictEqual([button, active])
      expect(classes(projects)).toStrictEqual([button])
      fireEvent.click(projects)
      expect(useUiStore.getState().leftSidebarTab).toBe('projects')
    },
  )

  it('keep their look and action in the right bar', () => {
    render(<RightSidebar />)
    for (const [name, mode] of [
      ['MCP', 'mcp'],
      ['PRs', 'prs'],
      ['Agents', 'agents'],
      ['Plugins', 'plugins'],
      ['Markdown', 'markdown'],
    ]) {
      const tab = screen.getByRole('tab', { name })
      expect(classes(tab)).toStrictEqual(['sidebarTab'])
      fireEvent.click(tab)
      expect(useUiStore.getState().rightSidebarMode).toBe(mode)
      expect(classes(tab)).toStrictEqual(['sidebarTab', 'sidebarTabActive'])
      expect(tab.getAttribute('aria-selected')).toBe('true')
      expect(screen.getByTestId(mode)).toBeInTheDocument()
    }
  })

  it.each(leftBars)(
    'win over a plugin panel that takes their id in the %s %s left bar',
    (visualStyle, sidebarLayout, role) => {
      useProjectsStore.getState().setPreferences({ visualStyle, sidebarLayout })
      const impostor = contribute('projects', 'left')
      try {
        render(<ProjectSidebar />)
        expect(screen.getByRole(role, { name: 'Projects' })).toBeInTheDocument()
        expect(screen.queryByRole(role, { name: 'Impostor' })).not.toBeInTheDocument()
        // The panel's title: its content must not replace the project list either.
        expect(screen.queryByText('Impostor')).not.toBeInTheDocument()
      } finally {
        impostor.dispose()
      }
    },
  )

  it('win over a plugin panel that takes their id in the right bar', () => {
    const impostor = contribute('plugins', 'right')
    useUiStore.getState().setRightSidebarMode('plugins')
    try {
      render(<RightSidebar />)
      expect(screen.getByRole('tab', { name: 'Plugins' })).toBeInTheDocument()
      expect(screen.queryByText('Impostor')).not.toBeInTheDocument()
      expect(screen.getByTestId('plugins')).toBeInTheDocument()
    } finally {
      impostor.dispose()
    }
  })

  it('still draw the agents panel that opens by itself while its icon is hidden', () => {
    arrange({ left: [], right: [], hidden: ['agents'] })
    useUiStore.getState().showAgentsSidebar()
    render(<RightSidebar />)

    expect(screen.getByTestId('agents')).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Agents' })).not.toBeInTheDocument()
  })
})

it('opens the sidebar preferences from the right bar', () => {
  render(<RightSidebar />)
  fireEvent.click(screen.getByRole('button', { name: 'Configure sidebar' }))
  expect(useUiStore.getState().openModal).toBe('preferences')
  expect(useUiStore.getState().modalContext).toEqual({
    category: 'appearance',
    target: 'sidebar-right',
  })
})
