import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// tauri-plugin-dialog 2.7.2 (src/init-iife.js) replaces window.confirm with an async call to a
// command that no longer exists. Its promise is always truthy, so guarded actions ran unasked.
const DIALOG_PLUGIN_CONFIRM = 'window.confirm = async () => false'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
const run = (script: string) => new Function(`'use strict'; ${script}`)()

describe('window.confirm stays the webview dialog', () => {
  let nativeConfirm: typeof window.confirm

  beforeEach(() => {
    nativeConfirm = window.confirm
  })

  afterEach(() => {
    Object.defineProperty(window, 'confirm', {
      configurable: true,
      writable: true,
      value: nativeConfirm,
    })
  })

  it.each([true, false])(
    'still returns the native answer (%s) after the dialog plugin assigns its replacement',
    (answer) => {
      window.confirm = () => answer
      run(read('src-tauri/src/system/native_confirm.js'))
      run(DIALOG_PLUGIN_CONFIRM)

      expect(window.confirm('Delete?')).toBe(answer)
    },
  )

  it('lets a page replace confirm once the plugin has had its turn', () => {
    window.confirm = () => false
    run(read('src-tauri/src/system/native_confirm.js'))
    run(DIALOG_PLUGIN_CONFIRM)
    window.confirm = () => true

    expect(window.confirm('Leave?')).toBe(true)
  })

  it('injects the guard before the dialog plugin', () => {
    const lib = read('src-tauri/src/lib.rs')
    const guard = lib.indexOf('.plugin(native_confirm())')
    const dialog = lib.indexOf('.plugin(tauri_plugin_dialog::init())')

    expect(lib).toContain('.js_init_script(include_str!("system/native_confirm.js"))')
    expect(guard, 'the guard must be registered').toBeGreaterThan(-1)
    expect(guard, 'tauri runs plugin scripts in registration order').toBeLessThan(dialog)
  })
})
