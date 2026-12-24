import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve('src/components/XTermView/XTermView.module.css'), 'utf8')

function declarationsOf(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return css.match(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`))?.[1] ?? ''
}

describe('terminal host padding', () => {
  // The fit addon reads the host's height with its padding in, so the padding sits on the xterm.
  it('keeps the padding off the host', () => {
    expect(declarationsOf('.host')).not.toMatch(/padding/)
  })

  it('puts the padding on the xterm itself', () => {
    expect(declarationsOf('.host :global(.xterm)')).toMatch(/padding: 4px 6px 2px 8px;/)
  })
})
