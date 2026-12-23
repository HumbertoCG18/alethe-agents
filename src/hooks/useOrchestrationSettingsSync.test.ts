import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LAB_ROLES } from '../lib/orchestrator/playbookSets'
import {
  orchestratorApplySettings,
  orchestratorPlaybooks,
  orchestratorSetPlaybooks,
  type SkillPlaybooks,
} from '../lib/tauri/orchestrator'
import { EMPTY_PROJECTS_FILE } from '../lib/types'
import { useProjectsStore } from '../stores/projectsStore'
import { useUiStore } from '../stores/uiStore'
import { useOrchestrationSettingsSync } from './useOrchestrationSettingsSync'
import { PLAYBOOKS_RECHECK_MS, usePlaybooksSync } from './usePlaybooksSync'

vi.mock('../lib/tauri/orchestrator', () => ({
  orchestratorApplySettings: vi.fn(async () => undefined),
  orchestratorPlaybooks: vi.fn(),
  orchestratorSetPlaybooks: vi.fn(async () => undefined),
}))

const applied = vi.mocked(orchestratorApplySettings)
const read = vi.mocked(orchestratorPlaybooks)
const delivered = vi.mocked(orchestratorSetPlaybooks)

const file = (set: SkillPlaybooks['set']): SkillPlaybooks => ({
  text: 'version: 1\n',
  path: 'C:/Alethe/alethe-playbooks.yaml',
  custom: set !== 'alethe',
  set,
  hasCopy: false,
  version: '',
  kept: null,
})

const reviewer = {
  name: 'reviewer',
  agent: 'codex' as const,
  model: 'gpt-6.1-sol',
  effort: 'medium',
  readOnly: true,
  timeoutSeconds: 600,
}

beforeEach(() => {
  applied.mockClear()
  useProjectsStore.setState({ ...structuredClone(EMPTY_PROJECTS_FILE), hydrated: false })
  useUiStore.setState({ playbookSet: 'alethe' })
})

// The orchestrator only knows the Orchestration settings the app sends it (#254).
describe('useOrchestrationSettingsSync', () => {
  it('says so when the orchestrator does not take the settings', async () => {
    applied.mockRejectedValueOnce('invalid type: floating point')
    useUiStore.setState({ toasts: [] })
    renderHook(() => useOrchestrationSettingsSync())

    useProjectsStore.setState({ hydrated: true })

    await waitFor(() =>
      expect(useUiStore.getState().toasts).toContainEqual(
        expect.objectContaining({ body: expect.stringContaining('invalid type') }),
      ),
    )
  })

  it('sends the saved settings once they are loaded, and again when they change', async () => {
    renderHook(() => useOrchestrationSettingsSync())
    expect(applied).not.toHaveBeenCalled()

    useProjectsStore.setState({ hydrated: true })
    await waitFor(() =>
      expect(applied).toHaveBeenLastCalledWith(EMPTY_PROJECTS_FILE.preferences.orchestration),
    )

    const { preferences, setPreferences } = useProjectsStore.getState()
    setPreferences({ orchestration: { ...preferences.orchestration, roles: [reviewer] } })
    await waitFor(() =>
      expect(applied).toHaveBeenLastCalledWith(expect.objectContaining({ roles: [reviewer] })),
    )
  })

  it('waits for the playbook set, then sends the roles of that set', async () => {
    useUiStore.setState({ playbookSet: null })
    useProjectsStore.setState({ hydrated: true })
    renderHook(() => useOrchestrationSettingsSync())
    expect(applied).not.toHaveBeenCalled()

    act(() => useUiStore.setState({ playbookSet: 'lab' }))

    await waitFor(() => expect(applied).toHaveBeenCalledTimes(1))
    expect(applied.mock.calls[0][0].roles).toEqual(LAB_ROLES)
  })

  // Applying rewrites the skill policy, so it must not follow the file around.
  it('does not apply again on a set switch, a focus or the recheck timer', async () => {
    vi.useFakeTimers()
    try {
      useUiStore.setState({ playbookSet: null })
      useProjectsStore.setState({ hydrated: true })
      read.mockResolvedValue(file('alethe'))
      renderHook(() => {
        useOrchestrationSettingsSync()
        usePlaybooksSync()
      })
      await vi.waitFor(() => expect(applied).toHaveBeenCalledTimes(1))

      read.mockResolvedValue(file('lab'))
      await act(() => vi.advanceTimersByTimeAsync(PLAYBOOKS_RECHECK_MS))
      await vi.waitFor(() => expect(useUiStore.getState().playbookSet).toBe('lab'))
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
        await vi.advanceTimersByTimeAsync(0)
      })

      expect(delivered.mock.calls.length).toBeGreaterThan(1)
      expect(applied).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
