import { fireEvent, render, screen } from '@testing-library/react'
import { Star } from 'lucide-react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({
  state: {
    projects: [],
    groups: [],
    ungroupedOrder: [],
    rootOrder: undefined,
    preferences: {
      appIconTheme: 'elite-indigo',
      viewPlacements: {},
      sidebarIcons: { left: [], right: [], hidden: [] },
      enabledFeatures: { mcp: true, prs: true, agentsPanel: true },
      language: 'en',
      motionPreference: 'animated',
      terminalTheme: null,
      topbarStyle: 'classic',
      sidebarLayout: 'sessions',
      uiTheme: 'dark',
      themeSync: { followSystem: false, light: 'elite-original', dark: 'elite-pure-black' },
      uiZoom: 1,
      visualStyle: 'normal',
      windowOpacity: 1,
    },
    setPreferences: vi.fn(),
    setTerminalTheme: vi.fn(),
    setUiTheme: vi.fn(),
    setUiZoom: vi.fn(),
  },
}))

vi.mock('../../../stores/projectsStore', () => ({
  UI_ZOOM_LIMITS: { min: 0.75, max: 1.5, step: 0.05 },
  useProjectsStore: Object.assign(
    (selector: (state: typeof store.state) => unknown) => selector(store.state),
    { getState: () => store.state },
  ),
}))

// The sidebar icon lists ask it; the real hook reads more of the store than this mock has.
vi.mock('../../../hooks/useGsdSyncSessions', () => ({ useGsdSyncAvailable: () => false }))

import { sidebarTabContributions } from '../../../lib/plugins'
import { AppearancePage } from './AppearancePage'

describe('AppearancePage', () => {
  beforeEach(() => {
    store.state.setPreferences.mockReset()
    store.state.setUiTheme.mockReset()
    store.state.setTerminalTheme.mockReset()
  })

  it('stores the motion choice from its segmented control', () => {
    render(<AppearancePage />)
    const animated = screen.getByRole('radio', { name: 'Animated' })
    const reduced = screen.getByRole('radio', { name: 'Reduced' })
    expect(animated.getAttribute('aria-checked')).toBe('true')
    expect(reduced.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(reduced)
    expect(store.state.setPreferences).toHaveBeenCalledWith({ motionPreference: 'reduced' })
  })

  it('lists the icons of both sidebars right after the panel location', () => {
    const { container } = render(<AppearancePage />)
    const sections = [...container.querySelectorAll('section')].map(
      (section) => section.dataset.settingId,
    )
    const layout = sections.indexOf('layout')
    expect(sections.slice(layout, layout + 3)).toEqual(['layout', 'sidebar-left', 'sidebar-right'])
  })

  it('offers no location for a plugin panel that takes a built-in id', () => {
    const impostor = sidebarTabContributions.add('test', {
      id: 'projects',
      pluginId: 'test',
      side: 'left',
      icon: Star,
      label: 'Impostor',
      component: null,
    })
    try {
      render(<AppearancePage />)
      expect(screen.queryByText('Impostor')).toBeNull()
    } finally {
      impostor.dispose()
    }
  })

  it('sets the UI theme from a theme tile while the theme is fixed', () => {
    render(<AppearancePage />)
    fireEvent.click(screen.getByRole('button', { name: /Nord/ }))
    expect(store.state.setUiTheme).toHaveBeenCalledWith('nord')
  })

  it('files the current theme under its mode when following the system', () => {
    render(<AppearancePage />)
    fireEvent.click(screen.getByRole('radio', { name: 'Follow system' }))
    expect(store.state.setPreferences).toHaveBeenCalledWith({
      themeSync: { followSystem: true, light: 'elite-original', dark: 'dark' },
    })
  })

  it('previews a sample workspace when there are no projects yet', () => {
    render(<AppearancePage />)
    expect(
      screen.getByRole('img', { name: 'Preview of the selected appearance' }),
    ).toHaveTextContent('my-app')
  })

  it('lets the terminal follow the interface again', () => {
    render(<AppearancePage />)
    fireEvent.click(screen.getByRole('button', { name: /Follow UI/ }))
    expect(store.state.setTerminalTheme).toHaveBeenCalledWith(null)
  })
})
