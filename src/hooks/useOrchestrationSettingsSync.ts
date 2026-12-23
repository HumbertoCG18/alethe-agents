import { useEffect } from 'react'

import { translate } from '../lib/i18n'
import { normalizeOrchestrationSettings } from '../lib/orchestrator/orchestrationSettings'
import { effectiveOrchestration } from '../lib/orchestrator/playbookSets'
import { orchestratorApplySettings } from '../lib/tauri/orchestrator'
import { useProjectsStore } from '../stores/projectsStore'
import { useUiStore } from '../stores/uiStore'

/**
 * Keeps the orchestrator on the roles and limits saved in Preferences. It runs at the app level
 * because a planner can delegate without any orchestration pane open.
 */
export function useOrchestrationSettingsSync(): void {
  const hydrated = useProjectsStore((state) => state.hydrated)
  const orchestration = useProjectsStore((state) => state.preferences.orchestration)
  const setRoles = useProjectsStore((state) => state.preferences.playbookSetRoles)
  // Only whether it was read: a set switch is delivered with its playbooks, and applying here too
  // would rewrite the skill policy on every switch.
  const setKnown = useUiStore((state) => state.playbookSet !== null)
  const pushToast = useUiStore((state) => state.pushToast)

  useEffect(() => {
    // Before the saved file and the set are read these may not be the roles in force.
    if (!hydrated || !setKnown) return
    const { playbookSet } = useUiStore.getState()
    const settings = effectiveOrchestration(orchestration, setRoles, playbookSet)
    // A role still being edited into shape is left out rather than handed to planners half-made.
    orchestratorApplySettings(normalizeOrchestrationSettings(settings)).catch((error: unknown) => {
      // Otherwise planners would quietly keep the previous roles, such as a writable one the
      // person just made read-only. The next change sends everything again.
      const locale = useProjectsStore.getState().preferences.language
      pushToast({
        title: translate(locale, 'orchestrator.settingsNotApplied'),
        body: translate(locale, 'orchestrator.settingsNotAppliedBody', { error: String(error) }),
      })
    })
  }, [hydrated, orchestration, setRoles, setKnown, pushToast])
}
