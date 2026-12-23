import { describe, expect, it, vi } from 'vitest'

import { SYNC_FORMAT } from '../contract'
import type { ScopeContext } from '../host'
import { settingsScope } from './settings'

function contextWith(setPreferences: ReturnType<typeof vi.fn>): ScopeContext {
  return { host: { setPreferences, setPluginEnabled: vi.fn() } } as unknown as ScopeContext
}

const payload = (preferences: Record<string, unknown>) => ({
  format: SYNC_FORMAT,
  preferences,
  plugins: {},
})

describe('settings sync', () => {
  it('ignores a synced UI theme while this device follows its system mode', async () => {
    const setPreferences = vi.fn()
    const followSystem = { followSystem: true, light: 'min-light', dark: 'dracula' }
    await settingsScope.apply(
      contextWith(setPreferences),
      payload({ uiTheme: 'nord', themeSync: followSystem, uiZoom: 1.1 }),
      payload({ uiTheme: 'dracula', themeSync: followSystem, uiZoom: 1 }),
    )
    expect(setPreferences).toHaveBeenCalledWith({ uiZoom: 1.1 })
  })

  it('collects, parses and applies the sidebar icon choice', async () => {
    const sidebarIcons = { left: ['files'], right: [], hidden: ['mcp'] }
    const host = { preferences: () => ({ sidebarIcons }), plugins: async () => [] }

    const collected = await settingsScope.collect({ host } as unknown as ScopeContext)
    expect(collected.preferences).toEqual({ sidebarIcons })
    expect(settingsScope.parse(payload({ sidebarIcons }))?.preferences).toEqual({ sidebarIcons })

    const setPreferences = vi.fn()
    await settingsScope.apply(contextWith(setPreferences), payload({ sidebarIcons }), payload({}))
    expect(setPreferences).toHaveBeenCalledWith({ sidebarIcons })
  })

  it('collects, parses and applies the roles of each playbook set', async () => {
    const playbookSetRoles = { lab: { roles: [], routing: { preset: 'custom', rules: [] } } }
    const host = { preferences: () => ({ playbookSetRoles }), plugins: async () => [] }

    const collected = await settingsScope.collect({ host } as unknown as ScopeContext)
    expect(collected.preferences).toEqual({ playbookSetRoles })
    expect(settingsScope.parse(payload({ playbookSetRoles }))?.preferences).toEqual({
      playbookSetRoles,
    })

    const setPreferences = vi.fn()
    await settingsScope.apply(
      contextWith(setPreferences),
      payload({ playbookSetRoles }),
      payload({ playbookSetRoles: {} }),
    )
    expect(setPreferences).toHaveBeenCalledWith({ playbookSetRoles })
  })

  it('keeps both edits when two devices change the roles of different sets', () => {
    const roles = (effort: string) => ({ roles: [{ name: 'reviewer', effort }] })
    const sets = (lab: string, custom: string) =>
      payload({ playbookSetRoles: { lab: roles(lab), custom: roles(custom) } })

    const merged = settingsScope.merge(
      sets('low', 'low'),
      sets('high', 'low'),
      sets('low', 'max'),
      contextWith(vi.fn()),
    )

    expect(merged.preferences.playbookSetRoles).toEqual({
      lab: roles('high'),
      custom: roles('max'),
    })
  })

  it('applies a synced UI theme when the theme is fixed', async () => {
    const setPreferences = vi.fn()
    const fixed = { followSystem: false, light: 'min-light', dark: 'dracula' }
    await settingsScope.apply(
      contextWith(setPreferences),
      payload({ uiTheme: 'nord', themeSync: fixed }),
      payload({ uiTheme: 'dracula', themeSync: fixed }),
    )
    expect(setPreferences).toHaveBeenCalledWith({ uiTheme: 'nord' })
  })
})
