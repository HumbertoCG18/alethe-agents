import { describe, expect, it } from 'vitest'

import {
  arrangeSidebarIcons,
  contributedSidebarViews,
  reorderSidebarIcons,
  sidebarIconIds,
  visibleSidebarIcons,
} from './sidebarIcons'

describe('sidebar icons', () => {
  it('lists each bar in its default order, with the views placed in it', () => {
    expect(sidebarIconIds('left', ['git'])).toEqual(['projects', 'files', 'git'])
    expect(
      sidebarIconIds('right', ['todos'], { gsdSync: true, mcp: true, prs: true, agents: true }),
    ).toEqual(['markdown', 'gsdSync', 'todos', 'mcp', 'prs', 'agents', 'plugins'])
    expect(sidebarIconIds('right', [])).toEqual(['markdown', 'plugins'])
  })

  it('drops the contributed views that take a built-in id, whichever bar they sit in', () => {
    const builtIn = ['projects', 'files', 'markdown', 'gsdSync', 'mcp', 'prs', 'agents', 'plugins']
    const views = [...builtIn, 'chat', 'git'].map((id) => ({ id }))
    expect(contributedSidebarViews(views)).toEqual([{ id: 'git' }])
  })

  it('follows the saved order and skips icons the bar does not show', () => {
    expect(
      arrangeSidebarIcons(['projects', 'files'], ['files', 'gone', 'projects', 'files']),
    ).toEqual(['files', 'projects'])
  })

  it('puts a view the saved order does not know right after its default predecessor', () => {
    const ids = sidebarIconIds('right', ['todos', 'new.view'])
    expect(arrangeSidebarIcons(ids, ['plugins', 'todos', 'markdown'])).toEqual([
      'plugins',
      'todos',
      'new.view',
      'markdown',
    ])
    expect(arrangeSidebarIcons(['first', 'projects'], ['projects'])).toEqual(['first', 'projects'])
  })

  it('keeps the ids a bar does not show when it is reordered, each after its neighbor', () => {
    const saved = ['jev', 'markdown', 'mcp', 'gone.view', 'plugins']
    expect(reorderSidebarIcons(saved, ['plugins', 'markdown'])).toEqual([
      'jev',
      'plugins',
      'markdown',
      'mcp',
      'gone.view',
    ])
    expect(reorderSidebarIcons([], ['files', 'projects'])).toEqual(['files', 'projects'])
  })

  it('reads a partial setting, as an older synced one, without failing', () => {
    const partial = JSON.parse('{ "left": ["files"], "right": null }')
    expect(visibleSidebarIcons('left', ['projects', 'files'], partial)).toEqual([
      'projects',
      'files',
    ])
    expect(visibleSidebarIcons('right', ['markdown'], undefined)).toEqual(['markdown'])
  })

  it('hides MCP and Plugins with the saved choice that still names the removed jev', () => {
    const prefs = { left: [], right: [], hidden: ['jev', 'mcp', 'plugins'] }
    const ids = sidebarIconIds('right', [], { mcp: true, prs: true, agents: true })
    expect(visibleSidebarIcons('right', ids, prefs)).toEqual(['markdown', 'prs', 'agents'])
  })

  it('never hides the icons each bar falls back to', () => {
    const prefs = { left: [], right: [], hidden: ['projects', 'files', 'markdown'] }
    expect(visibleSidebarIcons('left', ['projects', 'files'], prefs)).toEqual(['projects'])
    expect(visibleSidebarIcons('right', ['markdown'], prefs)).toEqual(['markdown'])
  })
})
