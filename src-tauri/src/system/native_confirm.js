// tauri-plugin-dialog replaces window.confirm with a call to a command it no longer has, so every
// guarded action ran without asking. This runs before the plugin's script: the setter ignores that
// one assignment, then leaves a plain property, so a page in the browser pane can still replace it.
const nativeConfirm = window.confirm.bind(window)
Object.defineProperty(window, 'confirm', {
  configurable: true,
  get: () => nativeConfirm,
  set() {
    Object.defineProperty(window, 'confirm', {
      configurable: true,
      writable: true,
      value: nativeConfirm,
    })
  },
})
