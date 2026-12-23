import { type MutableRefObject, useEffect, useState } from 'react'

import { useT } from '../../../../lib/i18n'
import { notifyPlaybooksChanged, PLAYBOOK_SET_CHOSEN_KEY } from '../../../../lib/playbooks/changes'
import { attachDocs } from '../../../../lib/playbooks/flowView'
import { createPlaybooksState, type PlaybooksState } from '../../../../lib/playbooks/state'
import { writeScopedStorage } from '../../../../lib/storageNamespace'
import {
  orchestratorPlaybooks,
  orchestratorResetPlaybooks,
  type SkillPlaybooks,
} from '../../../../lib/tauri'
import type { PlaybookSet } from '../../../../lib/types'
import { useUiStore } from '../../../../stores/uiStore'
import type { PlaybooksGuard } from './context'
import styles from './Playbooks.module.css'
import { PlaybooksEditor } from './PlaybooksEditor'
import { PlaybookSetBar } from './PlaybookSetBar'
import { playbooksErrorText } from './usePlaybooksSave'

type Loaded = { file: SkillPlaybooks; state: PlaybooksState; generation: number }
/** `message` is null for a file that is not text; `file` is null when it could not be read. */
type Failure = { message: string | null; file: SkillPlaybooks | null }

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function PlaybooksPage({
  guard,
  onOpenOrchestration,
  leave = (go) => go(),
}: {
  guard?: MutableRefObject<PlaybooksGuard | null>
  onOpenOrchestration?: () => void
  /** Runs `go` once any unsaved edit is saved or discarded. */
  leave?: (go: () => void) => void
} = {}) {
  const t = useT()
  const pushToast = useUiStore((state) => state.pushToast)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<Failure | null>(null)
  const [generation, setGeneration] = useState(0)
  const [switching, setSwitching] = useState(false)
  const [resetting, setResetting] = useState<'confirm' | 'busy' | null>(null)
  const [copied, setCopied] = useState(false)
  const [resetError, setResetError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    orchestratorPlaybooks()
      .then((file) => {
        if (!live) return
        setSwitching(false)
        if (file.text === null) {
          setError({ message: null, file })
          return
        }
        try {
          const state = createPlaybooksState(file.text)
          attachDocs(state, file.set)
          setLoaded({ file, state, generation })
          setError(null)
        } catch (failure) {
          setError({ message: errorText(failure), file })
        }
      })
      .catch((failure: unknown) => {
        if (!live) return
        setSwitching(false)
        setError({ message: errorText(failure), file: null })
      })
    return () => {
      live = false
    }
  }, [generation])

  const reload = () => setGeneration((value) => value + 1)

  const switchSet = async (target: PlaybookSet) => {
    setSwitching(true)
    let file: SkillPlaybooks
    try {
      file = await orchestratorPlaybooks(target)
    } catch (failure) {
      pushToast({ title: t('playbooks.setFailed'), body: playbooksErrorText(t, failure) })
      setSwitching(false)
      return
    }
    try {
      writeScopedStorage(PLAYBOOK_SET_CHOSEN_KEY, '1')
    } catch {
      // Storage can be blocked; only the set name on the roles screen depends on this
    }
    if (file.kept) pushToast({ title: t('playbooks.setKept'), body: file.kept })
    // The selector stays off until the next planner call would get the new set.
    try {
      await notifyPlaybooksChanged()
    } catch (failure) {
      pushToast({
        title: t('playbooks.setNotDelivered'),
        body: t('playbooks.setNotDeliveredBody', { error: errorText(failure) }),
      })
    }
    reload()
  }

  const reset = async (version: string) => {
    setResetting('busy')
    setResetError(null)
    try {
      await orchestratorResetPlaybooks(version)
      void notifyPlaybooksChanged()
      setResetting(null)
      reload()
    } catch (failure) {
      setResetting(null)
      setResetError(playbooksErrorText(t, failure))
    }
  }

  const failureScreen = ({ message, file }: Failure) => (
    <div className={styles.status} role="alert">
      <p>{t('playbooks.loadFailed', { error: message ?? t('playbooks.notText') })}</p>
      {resetError ? <p>{t('playbooks.resetFailed', { error: resetError })}</p> : null}
      {resetting && file ? (
        <>
          <p>{t(file.set === 'lab' ? 'playbooks.resetLabConfirm' : 'playbooks.resetConfirm')}</p>
          <div className={styles.saveRow}>
            {file.text !== null ? (
              <button
                type="button"
                className={styles.button}
                onClick={() => {
                  void navigator.clipboard?.writeText(file.text ?? '').then(() => setCopied(true))
                }}
              >
                {copied ? t('playbooks.copied') : t('playbooks.copyCurrent')}
              </button>
            ) : null}
            <button
              type="button"
              className={`${styles.button} ${styles.primary}`}
              disabled={resetting === 'busy'}
              onClick={() => void reset(file.version)}
            >
              {t(
                file.set === 'lab'
                  ? 'playbooks.resetLabConfirmButton'
                  : 'playbooks.resetConfirmButton',
              )}
            </button>
            <button
              type="button"
              className={styles.button}
              disabled={resetting === 'busy'}
              onClick={() => setResetting(null)}
            >
              {t('common.cancel')}
            </button>
          </div>
        </>
      ) : (
        <div className={styles.saveRow}>
          <button type="button" className={styles.button} onClick={reload}>
            {t('playbooks.retry')}
          </button>
          {file ? (
            <button
              type="button"
              className={styles.button}
              onClick={() => {
                setCopied(false)
                setResetting('confirm')
              }}
            >
              {t(file.set === 'lab' ? 'playbooks.resetLab' : 'playbooks.resetBundled')}
            </button>
          ) : null}
        </div>
      )}
    </div>
  )

  const content = switching ? (
    <div className={styles.status}>{t('playbooks.loading')}</div>
  ) : error ? (
    failureScreen(error)
  ) : loaded ? (
    <PlaybooksEditor
      key={loaded.generation}
      file={loaded.file}
      initial={loaded.state}
      onSaved={(file) => setLoaded((current) => (current ? { ...current, file } : current))}
      onDiscard={() => {
        // Off screen while the file is read again, so nothing typed meanwhile is lost.
        setSwitching(true)
        reload()
      }}
      guard={guard}
      onOpenOrchestration={onOpenOrchestration}
    />
  ) : (
    <div className={styles.status}>{t('playbooks.loading')}</div>
  )
  const shown = error ? error.file : loaded?.file
  if (!shown) return content
  return (
    <PlaybookSetBar
      set={shown.set}
      hasCopy={shown.hasCopy}
      disabled={switching}
      onSelect={(next) => leave(() => void switchSet(next))}
    >
      {content}
    </PlaybookSetBar>
  )
}
