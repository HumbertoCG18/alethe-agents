import { type MutableRefObject, useEffect, useLayoutEffect, useState } from 'react'

import { type TFunction, useT } from '../../../../lib/i18n'
import type { MessageKey } from '../../../../lib/i18n/messages/en'
import { notifyPlaybooksChanged } from '../../../../lib/playbooks/changes'
import { problemPlaybooks, saveLayout } from '../../../../lib/playbooks/flowView'
import {
  exportData,
  isContentEdited,
  isEdited,
  type PlaybooksState,
  toYaml,
} from '../../../../lib/playbooks/state'
import { playbooksProblems } from '../../../../lib/playbooks/validate'
import { orchestratorSavePlaybooks, type SkillPlaybooks } from '../../../../lib/tauri'
import type { PlaybookSet } from '../../../../lib/types'
import { useUiStore } from '../../../../stores/uiStore'
import { type PlaybooksGuard } from './context'

// The refusals the backend names, which the person must never see as codes.
const NAMED_ERRORS: Record<string, MessageKey> = {
  playbook_set_changed: 'playbooks.setChanged',
  playbook_copy_exists: 'playbooks.copyExists',
  playbook_set_missing: 'playbooks.setMissing',
}

export function playbooksErrorText(t: TFunction, error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const key = NAMED_ERRORS[raw]
  return key ? t(key) : raw
}

type PlaybooksSaveOptions = {
  s: PlaybooksState
  /** The file as last read or saved; a save is refused once it changed on disk. */
  file: SkillPlaybooks
  t: ReturnType<typeof useT>
  onSaved: (file: SkillPlaybooks) => void
  bump: () => void
  guard?: MutableRefObject<PlaybooksGuard | null>
  escape: () => void
}

/** Saving the playbooks file, and the guard the settings dialog uses to save or keep edits. */
export function usePlaybooksSave(options: PlaybooksSaveOptions) {
  const { s, file, t, onSaved, bump, guard, escape } = options
  const { set } = file
  // The original is never written over a stored copy.
  const copyExists = set === 'alethe' && file.hasCopy
  const pushToast = useUiStore((state) => state.pushToast)
  const [saving, setSaving] = useState(false)

  // Block positions are kept by the app, so saving only them writes no file.
  const copyBlocked = () => copyExists && isContentEdited(s)
  const canSave = () =>
    !copyBlocked() && !problemPlaybooks(s).length && !playbooksProblems(exportData(s)).length

  const save = async (): Promise<boolean> => {
    if (saving || !canSave()) return false
    const keepLayout = (under: PlaybookSet) =>
      Object.values(s.workflows).forEach((w) => {
        if (w.kind === 'playbook') saveLayout(w, under)
      })
    if (!isContentEdited(s)) {
      keepLayout(set)
      s.layoutEdited = false
      bump()
      return true
    }
    setSaving(true)
    const { globalEdited, layoutEdited } = s
    const edited = Object.values(s.workflows).filter((w) => w.edited)
    try {
      const text = toYaml(s)
      // Cleared before the write, so an edit made during it marks itself as unsaved.
      edited.forEach((w) => {
        w.edited = false
      })
      s.globalEdited = false
      s.layoutEdited = false
      const saved = await orchestratorSavePlaybooks(text, file.version)
      void notifyPlaybooksChanged()
      // Saving the original turns it into the person's copy, so the positions go with the text.
      keepLayout(saved.set)
      onSaved(saved)
      bump()
      pushToast({ title: t('playbooks.saved'), body: saved.path })
      // False keeps the leave dialog from dropping an edit made meanwhile.
      return !isEdited(s)
    } catch (error) {
      edited.forEach((w) => {
        w.edited = true
      })
      s.globalEdited ||= globalEdited
      s.layoutEdited ||= layoutEdited
      pushToast({ title: t('playbooks.saveFailed'), body: playbooksErrorText(t, error) })
      return false
    } finally {
      setSaving(false)
    }
  }

  useLayoutEffect(() => {
    if (!guard) return
    // A write still under way may fail, and leaving then would drop what it carried.
    const dirty = () => saving || isEdited(s)
    guard.current = { dirty, canSave, copyBlocked, save, escape }
  })

  useEffect(() => {
    if (!guard) return
    return () => {
      guard.current = null
    }
  }, [guard])

  const fileNote: MessageKey =
    set === 'lab'
      ? 'playbooks.sourceLab'
      : file.custom
        ? 'playbooks.sourceCustom'
        : copyExists
          ? 'playbooks.copyExists'
          : 'playbooks.sourceBundled'

  return {
    saving,
    canSave,
    save,
    copyBlocked: copyBlocked(),
    copyReason: copyExists ? t('playbooks.copyExists') : undefined,
    fileNote: t(fileNote),
  }
}
