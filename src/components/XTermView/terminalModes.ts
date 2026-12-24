import type { Terminal } from '@xterm/xterm'

// Release the alternate screen and input modes left by a dead TUI.
const MODE_RESET_SEQUENCE =
  '\x1b[?1049l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1015l\x1b[?2004l\x1b[?1004l\x1b[?25h'

export function hasForeignTerminalModes(terminal: Terminal): boolean {
  return (
    terminal.buffer.active.type === 'alternate' ||
    terminal.modes.mouseTrackingMode !== 'none' ||
    terminal.modes.bracketedPasteMode ||
    terminal.modes.sendFocusMode
  )
}

// xterm sends DEFAULT-encoded mouse reports to onBinary, which the pane does not forward, so only
// SGR reports reach the program. The encoding is internal: no public API exposes it.
export function reportsMouse(terminal: Terminal): boolean {
  if (terminal.modes.mouseTrackingMode === 'none') return false
  const core = (terminal as { _core?: { coreMouseService?: { activeEncoding?: string } } })._core
  const encoding = core?.coreMouseService?.activeEncoding
  return encoding === 'SGR' || encoding === 'SGR_PIXELS'
}

// Reset only foreign modes and call onReset after xterm parses the reset.
export function resetTerminalModes(terminal: Terminal, onReset?: () => void): void {
  if (!hasForeignTerminalModes(terminal)) {
    onReset?.()
    return
  }
  terminal.write(MODE_RESET_SEQUENCE, onReset)
}
