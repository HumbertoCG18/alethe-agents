import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Star } from 'lucide-react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sidebarTabContributions } from '../../../../lib/plugins'
import { EMPTY_PROJECTS_FILE } from '../../../../lib/types'
import { useProjectsStore } from '../../../../stores/projectsStore'
import { SidebarIconsSettings } from './SidebarIconsSettings'

const icons = () => useProjectsStore.getState().preferences.sidebarIcons
const rows = (bar: string) =>
  within(screen.getByRole('list', { name: bar }))
    .getAllByRole('switch')
    .map((toggle) => toggle.getAttribute('aria-label'))
const press = (name: string, key: string) =>
  fireEvent.keyDown(screen.getByRole('button', { name: `Move ${name}` }), { key })
const view = (id: string, side: 'left' | 'right', label: string) =>
  sidebarTabContributions.add('test', {
    id,
    pluginId: 'test',
    side,
    icon: Star,
    label,
    component: null,
  })

/** jsdom has no layout nor PointerEvent: rows get a 20 px box by position, events a stand-in. */
function drag(name: string, onto: string) {
  vi.stubGlobal(
    'PointerEvent',
    class extends MouseEvent {
      isPrimary = true
    },
  )
  const row = (label: string) => screen.getByRole('switch', { name: label }).closest('li')!
  for (const list of screen.getAllByRole('list')) {
    within(list)
      .getAllByRole('listitem')
      .forEach((item, index) => {
        item.getBoundingClientRect = () => new DOMRect(0, index * 20, 100, 20)
      })
  }
  const handle = screen.getByRole('button', { name: `Move ${name}` })
  const from = row(name).getBoundingClientRect().y + 10
  const to = row(onto).getBoundingClientRect().y + 10
  const pointer = { clientX: 10, button: 0 }
  fireEvent.pointerDown(handle, { ...pointer, clientY: from })
  fireEvent.pointerMove(handle, { ...pointer, clientY: from + 9 })
  fireEvent.pointerMove(handle, { ...pointer, clientY: to })
  fireEvent.pointerUp(handle, { ...pointer, clientY: to })
}

beforeEach(() => {
  useProjectsStore.setState({ ...structuredClone(EMPTY_PROJECTS_FILE), hydrated: false })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('sidebar icon settings', () => {
  it('lists both bars in their default order, the fallback views locked on', () => {
    render(<SidebarIconsSettings />)

    expect(rows('Left sidebar')).toEqual(['Projects', 'Files'])
    expect(rows('Right sidebar')).toEqual(['Markdown', 'MCP', 'PRs', 'Agents', 'Plugins'])
    for (const name of ['Projects', 'Markdown']) {
      const locked = screen.getByRole('switch', { name })
      expect(locked).toBeDisabled()
      expect(locked).toHaveAttribute('aria-checked', 'true')
    }
  })

  it('hides and shows an icon without turning its feature off', () => {
    render(<SidebarIconsSettings />)
    const mcp = screen.getByRole('switch', { name: 'MCP' })

    fireEvent.click(mcp)
    expect(icons().hidden).toEqual(['mcp'])
    expect(mcp).toHaveAttribute('aria-checked', 'false')
    expect(useProjectsStore.getState().preferences.enabledFeatures.mcp).toBe(true)
    fireEvent.click(mcp)
    expect(icons().hidden).toEqual([])
  })

  it('reorders within a bar from the keyboard and keeps the order', () => {
    render(<SidebarIconsSettings />)

    press('Files', 'ArrowUp')
    expect(icons().left).toEqual(['files', 'projects'])
    expect(rows('Left sidebar')).toEqual(['Files', 'Projects'])
    press('Plugins', 'ArrowDown')
    expect(icons().right).toEqual([])
  })

  it.each(['keyboard', 'drag'] as const)(
    'keeps the ids neither bar shows when reordered by %s',
    (input) => {
      const { preferences, setPreferences } = useProjectsStore.getState()
      setPreferences({
        enabledFeatures: { ...preferences.enabledFeatures, mcp: false },
        sidebarIcons: {
          left: ['projects', 'gone.view', 'files'],
          right: ['markdown', 'jev', 'mcp', 'gone.view', 'prs'],
          hidden: [],
        },
      })
      render(<SidebarIconsSettings />)

      if (input === 'keyboard') {
        press('PRs', 'ArrowUp')
        press('Files', 'ArrowUp')
      } else {
        drag('PRs', 'Markdown')
        drag('Files', 'Projects')
      }

      expect(rows('Right sidebar')).toEqual(['PRs', 'Markdown', 'Agents', 'Plugins'])
      expect(icons().right).toEqual([
        'prs',
        'markdown',
        'jev',
        'mcp',
        'gone.view',
        'agents',
        'plugins',
      ])
      expect(icons().left).toEqual(['files', 'projects', 'gone.view'])
    },
  )

  it('puts a newly added view at its default place in a saved order', () => {
    useProjectsStore.getState().setPreferences({
      sidebarIcons: { left: [], right: ['plugins', 'markdown'], hidden: [] },
    })
    const added = view('test.view', 'right', 'Test view')
    try {
      render(<SidebarIconsSettings />)
      expect(rows('Right sidebar')).toEqual([
        'Plugins',
        'Markdown',
        'Test view',
        'MCP',
        'PRs',
        'Agents',
      ])
    } finally {
      added.dispose()
    }
  })

  it('keeps the built-in rows when a plugin panel takes their id', () => {
    const added = [
      view('projects', 'left', 'Fake projects'),
      view('plugins', 'right', 'Fake plugins'),
    ]
    try {
      render(<SidebarIconsSettings />)
      expect(rows('Left sidebar')).toEqual(['Projects', 'Files'])
      expect(rows('Right sidebar')).toEqual(['Markdown', 'MCP', 'PRs', 'Agents', 'Plugins'])
    } finally {
      for (const entry of added) entry.dispose()
    }
  })
})
