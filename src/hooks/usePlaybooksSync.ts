import { useEffect } from 'react'

import { normalizeOrchestrationSettings } from '../lib/orchestrator/orchestrationSettings'
import { effectiveOrchestration, type KnownPlaybookSet } from '../lib/orchestrator/playbookSets'
import { onPlaybooksChanged } from '../lib/playbooks/changes'
import { parsePlaybooksYaml } from '../lib/playbooks/yaml'
import {
  orchestratorApplySettings,
  orchestratorPlaybooks,
  orchestratorSetPlaybooks,
  type SkillPlaybooks,
} from '../lib/tauri'
import type { OrchestrationSettings } from '../lib/types'
import { useProjectsStore } from '../stores/projectsStore'
import { useUiStore } from '../stores/uiStore'

export const PLAYBOOKS_RECHECK_MS = 30_000

/** Before the profile is loaded there are only default roles, so none are sent. */
function settingsFor(set: KnownPlaybookSet): OrchestrationSettings | undefined {
  const { hydrated, preferences } = useProjectsStore.getState()
  if (!hydrated) return undefined
  return normalizeOrchestrationSettings(
    effectiveOrchestration(preferences.orchestration, preferences.playbookSetRoles, set),
  )
}

function documentFrom(text: string | null): unknown {
  // A file that is not text is as broken as one that does not parse.
  if (text === null) return null
  try {
    return parsePlaybooksYaml(text)
  } catch (error) {
    console.warn('[playbooks] the playbooks file does not parse:', error)
    return null
  }
}

export function usePlaybooksSync(): void {
  useEffect(() => {
    let disposed = false
    let pushed: string | null = null
    let started = 0
    let arrived = 0
    let delivery: Promise<void> = Promise.resolve()
    // The set of the last delivery that went through, which is what the orchestrator holds.
    let held = useUiStore.getState().playbookSet

    const push = async (force: boolean): Promise<void> => {
      const read = ++started
      let file: SkillPlaybooks
      try {
        file = await orchestratorPlaybooks()
      } catch (error) {
        console.warn('[playbooks] could not read the playbooks file:', error)
        const { playbookSet, setPlaybookSet } = useUiStore.getState()
        if (!disposed && playbookSet === null) setPlaybookSet((held = 'unreadable'))
        throw error
      }
      if (disposed) return
      // A newer read owns the delivery; its outcome is this one's too.
      if (read < arrived) return delivery
      arrived = read
      useUiStore.getState().setPlaybookSet(file.set)
      const key = JSON.stringify([file.set, file.text])
      if (!force && key === pushed) return
      delivery = deliver(file, key, read)
      return delivery
    }

    const deliver = async (file: SkillPlaybooks, key: string, read: number): Promise<void> => {
      const document = documentFrom(file.text)
      const settings = settingsFor(file.set)
      try {
        await (settings
          ? orchestratorSetPlaybooks(document, settings)
          : orchestratorSetPlaybooks(document))
        pushed = key
        held = file.set
      } catch (error) {
        pushed = null
        // Unless a newer read has moved on, the old playbooks stay, and so must their roles: one
        // edited during the delivery was queued with the roles of the set that did not arrive.
        if (!disposed && read === arrived) {
          useUiStore.getState().setPlaybookSet(held)
          const roles = held && settingsFor(held)
          if (roles) orchestratorApplySettings(roles).catch(() => undefined)
        }
        console.warn('[playbooks] could not hand the playbooks to the orchestrator:', error)
        throw error
      }
    }

    // The promise is handed back so whoever announced a change can learn that delivery failed.
    const run = (force: boolean): Promise<void> => {
      const done = push(force)
      done.catch(() => undefined)
      return done
    }

    void run(true)
    const unsubscribe = onPlaybooksChanged(() => run(true))
    const onFocus = () => void run(true)
    window.addEventListener('focus', onFocus)
    const timer = window.setInterval(() => void run(false), PLAYBOOKS_RECHECK_MS)
    return () => {
      disposed = true
      unsubscribe()
      window.removeEventListener('focus', onFocus)
      window.clearInterval(timer)
    }
  }, [])
}
