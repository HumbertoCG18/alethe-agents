import { useMemo } from 'react'

import {
  canFallBackToName,
  MAX_TIMEOUT_SECONDS,
} from '../../../../lib/orchestrator/orchestrationSettings'
import {
  effectiveOrchestration,
  orchestrationEdit,
} from '../../../../lib/orchestrator/playbookSets'
import type {
  OrchestrationRole,
  OrchestrationSettings,
  OrchestrationSkillSettings,
} from '../../../../lib/types'
import { useProjectsStore } from '../../../../stores/projectsStore'
import { useUiStore } from '../../../../stores/uiStore'

type OrchestrationSettingsApi = {
  settings: OrchestrationSettings
  save: (patch: Partial<OrchestrationSettings>) => void
  saveRole: (index: number, patch: Partial<OrchestrationRole>) => void
  saveSkill: (patch: Partial<OrchestrationSkillSettings>) => void
}

export function withValidFallbacks(roles: OrchestrationRole[]): OrchestrationRole[] {
  return roles.map((role) =>
    role.fallback && !canFallBackToName(role, role.fallback, roles)
      ? { ...role, fallback: null }
      : role,
  )
}

// A whole number of seconds from an input, null when left empty, undefined when out of range.
export function secondsFrom(raw: string): number | null | undefined {
  if (raw.trim() === '') return null
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 && value <= MAX_TIMEOUT_SECONDS ? value : undefined
}

/** The orchestration settings of the playbook set in force, stable until one of its parts changes. */
export function useActiveOrchestration(): OrchestrationSettings {
  const orchestration = useProjectsStore((state) => state.preferences.orchestration)
  const setRoles = useProjectsStore((state) => state.preferences.playbookSetRoles)
  const set = useUiStore((state) => state.playbookSet)
  return useMemo(
    () => effectiveOrchestration(orchestration, setRoles, set),
    [orchestration, setRoles, set],
  )
}

export function useOrchestrationSettings(): OrchestrationSettingsApi {
  const settings = useActiveOrchestration()
  const setPreferences = useProjectsStore((state) => state.setPreferences)

  const current = () => {
    const { orchestration, playbookSetRoles } = useProjectsStore.getState().preferences
    return effectiveOrchestration(
      orchestration,
      playbookSetRoles,
      useUiStore.getState().playbookSet,
    )
  }
  const save = (patch: Partial<OrchestrationSettings>) => {
    setPreferences(
      orchestrationEdit(
        useProjectsStore.getState().preferences,
        useUiStore.getState().playbookSet,
        patch.roles ? { ...patch, roles: withValidFallbacks(patch.roles) } : patch,
      ),
    )
  }
  const saveRole = (index: number, patch: Partial<OrchestrationRole>) => {
    save({ roles: current().roles.map((role, i) => (i === index ? { ...role, ...patch } : role)) })
  }
  const saveSkill = (patch: Partial<OrchestrationSkillSettings>) => {
    save({ skill: { ...current().skill, ...patch } })
  }

  return { settings, save, saveRole, saveSkill }
}
