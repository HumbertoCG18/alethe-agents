import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useOrchestrationSettings } from '../../components/modals/preferences/orchestration/useOrchestrationSettings'
import { useProjectsStore } from '../../stores/projectsStore'
import { useUiStore } from '../../stores/uiStore'
import {
  orchestratorApplySettings,
  orchestratorPlaybooks,
  orchestratorResetPlaybooks,
  orchestratorSavePlaybooks,
  orchestratorSetPlaybooks,
} from '../tauri/orchestrator'
import { DEFAULT_PREFERENCES, EMPTY_PROJECTS_FILE, type OrchestrationRole } from '../types'
import { normalizeOrchestrationSettings } from './orchestrationSettings'
import {
  effectiveOrchestration,
  LAB_ROLES,
  normalizePlaybookSetRoles,
  orchestrationEdit,
} from './playbookSets'

const invoked = vi.hoisted(() =>
  vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
)
vi.mock('@tauri-apps/api/core', () => ({ invoke: invoked }))

const reviewer: OrchestrationRole = {
  name: 'mine',
  agent: 'codex',
  model: null,
  effort: null,
  readOnly: true,
  timeoutSeconds: null,
}
const base = { ...DEFAULT_PREFERENCES.orchestration, roles: [reviewer], maxConcurrent: 7 }
const own = { roles: [{ ...reviewer, name: 'own' }], routing: base.routing }

beforeEach(() => {
  invoked.mockReset()
  invoked.mockResolvedValue(undefined)
  useProjectsStore.setState({ ...structuredClone(EMPTY_PROJECTS_FILE), hydrated: true })
  useUiStore.setState({ playbookSet: null })
})

describe('effectiveOrchestration', () => {
  it('keeps the saved settings for the original and before the file is read', () => {
    for (const set of ['alethe', 'unreadable', null] as const) {
      expect(effectiveOrchestration(base, { lab: own, custom: own }, set)).toBe(base)
    }
    expect(effectiveOrchestration(base, {}, 'custom')).toBe(base)
  })

  it('gives the lab its bundled roles and no rules, under the shared limits', () => {
    const lab = effectiveOrchestration(base, {}, 'lab')
    expect(lab.roles).toBe(LAB_ROLES)
    expect(lab.routing).toMatchObject({ preset: 'custom', rules: [] })
    expect(lab.maxConcurrent).toBe(7)
  })

  it('uses the roles a set has of its own', () => {
    for (const set of ['lab', 'custom'] as const) {
      expect(effectiveOrchestration(base, { [set]: own }, set).roles).toBe(own.roles)
    }
  })

  it('ships lab roles the orchestrator takes as they are', () => {
    expect(normalizeOrchestrationSettings({ roles: LAB_ROLES }).roles).toEqual(LAB_ROLES)
    expect(
      LAB_ROLES.map((r) => [r.name, r.agent, r.model, r.effort, r.readOnly, r.timeoutSeconds]),
    ).toEqual([
      ['reviewer', 'codex', 'gpt-6.3-astra', 'medium', true, 600],
      ['reviewer-high', 'codex', 'gpt-6.3-astra', 'high', true, 600],
      ['planner-t1', 'codex', 'gpt-6.3-astra', 'medium', true, 600],
      ['planner-t2', 'codex', 'gpt-6.3-astra', 'high', true, 600],
      ['planner-t3', 'codex', 'gpt-6.3-astra', 'high', true, 600],
      ['leitor', 'codex', 'gpt-6.3-astra', 'medium', true, 600],
      ['validador-externo', 'codex', 'gpt-6.3-astra', 'high', true, 1800],
      ['executor-t1', 'claude', 'haiku', 'high', false, 600],
      ['executor-t2', 'claude', 'sonnet', 'high', false, 600],
      ['executor-t3', 'claude', 'opus', 'high', false, 600],
    ])
  })
})

describe('orchestrationEdit', () => {
  const preferences = { orchestration: base, playbookSetRoles: {} }

  it('creates the set its own roles on the first role or rule edit', () => {
    const patch = orchestrationEdit(preferences, 'lab', { roles: [reviewer] })
    expect(patch.orchestration).toEqual(base)
    expect(patch.playbookSetRoles?.lab?.roles).toEqual([reviewer])
    expect(patch.playbookSetRoles?.lab?.routing).toMatchObject({ preset: 'custom', rules: [] })

    const routing = { ...base.routing, criticalThreshold: 55 }
    expect(orchestrationEdit(preferences, 'custom', { routing }).playbookSetRoles).toEqual({
      custom: { roles: base.roles, routing },
    })
  })

  it('creates nothing for limits, which every set shares', () => {
    expect(orchestrationEdit(preferences, 'lab', { maxConcurrent: 2 })).toEqual({
      orchestration: { ...base, maxConcurrent: 2 },
    })
  })

  it('writes the saved roles outside the lab and a copy', () => {
    for (const set of ['alethe', 'unreadable', null] as const) {
      expect(orchestrationEdit(preferences, set, { roles: [] })).toEqual({
        orchestration: { ...base, roles: [] },
      })
    }
  })
})

describe('normalizePlaybookSetRoles', () => {
  it('keeps only the lab and copy entries, with the roles the orchestrator would run', () => {
    const cleaned = normalizePlaybookSetRoles({
      lab: { roles: [reviewer, { name: 'bad name' }], routing: { preset: 'nope' } },
      custom: 'broken',
      alethe: own,
    })
    expect(Object.keys(cleaned)).toEqual(['lab'])
    expect(cleaned.lab?.roles).toEqual([reviewer])
    expect(cleaned.lab?.routing.preset).toBe('balanced')
    expect(normalizePlaybookSetRoles(null)).toEqual({})
  })
})

describe('useOrchestrationSettings under a playbook set', () => {
  it('returns the same settings object until something changes', () => {
    useUiStore.setState({ playbookSet: 'lab' })
    const { result, rerender } = renderHook(() => useOrchestrationSettings())
    const first = result.current.settings
    rerender()
    expect(result.current.settings).toBe(first)
  })

  it('edits the lab role on screen without touching the original ones', () => {
    useUiStore.setState({ playbookSet: 'lab' })
    const { result } = renderHook(() => useOrchestrationSettings())

    act(() => result.current.saveRole(0, { effort: 'low' }))

    const { orchestration, playbookSetRoles } = useProjectsStore.getState().preferences
    expect(orchestration.roles).toEqual([])
    expect(playbookSetRoles.lab?.roles[0]).toMatchObject({ name: 'reviewer', effort: 'low' })
    expect(result.current.settings.roles[0].effort).toBe('low')
  })
})

describe('orchestrator wrappers', () => {
  const settings = DEFAULT_PREFERENCES.orchestration
  const sequenceOf = (call: number) =>
    (invoked.mock.calls[call][1] as { sequence: number }).sequence

  it('names the set or the file version on every playbooks call', async () => {
    await orchestratorPlaybooks()
    await orchestratorPlaybooks('lab')
    await orchestratorSavePlaybooks('a: 1', 'v1')
    await orchestratorResetPlaybooks('v2')
    await orchestratorSetPlaybooks(null)

    expect(invoked.mock.calls).toEqual([
      ['orchestrator_playbooks', { select: undefined }],
      ['orchestrator_playbooks', { select: 'lab' }],
      ['orchestrator_save_playbooks', { text: 'a: 1', version: 'v1' }],
      ['orchestrator_reset_playbooks', { version: 'v2' }],
      ['orchestrator_set_playbooks', { document: null, sequence: sequenceOf(4) }],
    ])
  })

  it('queues a delivery that carries no settings too', async () => {
    let finish: () => void = () => undefined
    invoked.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))

    const first = orchestratorApplySettings(settings)
    const second = orchestratorSetPlaybooks(null)
    await new Promise((resolve) => setTimeout(resolve))
    expect(invoked).toHaveBeenCalledTimes(1)

    finish()
    await Promise.all([first, second])
    expect(invoked).toHaveBeenCalledTimes(2)
  })

  it('sends stamped settings one at a time, also after a failure', async () => {
    let fail: (error: Error) => void = () => undefined
    invoked.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))

    const first = orchestratorApplySettings(settings)
    const second = orchestratorSetPlaybooks({ version: 1 }, settings)
    await new Promise((resolve) => setTimeout(resolve))
    expect(invoked).toHaveBeenCalledTimes(1)

    fail(new Error('boom'))
    await expect(first).rejects.toThrow('boom')
    await second
    expect(invoked.mock.calls[1]).toEqual([
      'orchestrator_set_playbooks',
      { document: { version: 1 }, settings, sequence: sequenceOf(1) },
    ])
    expect(sequenceOf(1)).toBeGreaterThan(sequenceOf(0))
  })
})
