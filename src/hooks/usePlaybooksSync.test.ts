import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LAB_ROLES } from '../lib/orchestrator/playbookSets'
import { notifyPlaybooksChanged } from '../lib/playbooks/changes'
import {
  orchestratorApplySettings,
  orchestratorPlaybooks,
  orchestratorSetPlaybooks,
  type SkillPlaybooks,
} from '../lib/tauri'
import { EMPTY_PROJECTS_FILE } from '../lib/types'
import { useProjectsStore } from '../stores/projectsStore'
import { useUiStore } from '../stores/uiStore'
import { PLAYBOOKS_RECHECK_MS, usePlaybooksSync } from './usePlaybooksSync'

vi.mock('../lib/tauri', () => ({
  orchestratorApplySettings: vi.fn(async () => undefined),
  orchestratorPlaybooks: vi.fn(),
  orchestratorSetPlaybooks: vi.fn(async () => undefined),
}))

const read = vi.mocked(orchestratorPlaybooks)
const pushed = vi.mocked(orchestratorSetPlaybooks)
const applied = vi.mocked(orchestratorApplySettings)

const DIRECT = 'version: 1\nplaybooks:\n  direct:\n    phases:\n      - { id: do, who: lead }\n'
const CASCADE = DIRECT.replace('direct', 'cascade')
const file = (text: string | null, set: SkillPlaybooks['set'] = 'custom'): SkillPlaybooks => ({
  text,
  path: 'C:/Alethe/alethe-playbooks.yaml',
  custom: true,
  set,
  hasCopy: true,
  kept: null,
  version: 'v1',
})
const knownSet = () => useUiStore.getState().playbookSet
const loadProfile = () => useProjectsStore.setState({ hydrated: true })
const focus = () =>
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })

beforeEach(() => {
  read.mockReset()
  pushed.mockClear()
  applied.mockClear()
  read.mockResolvedValue(file(DIRECT))
  useProjectsStore.setState({ ...structuredClone(EMPTY_PROJECTS_FILE), hydrated: false })
  useUiStore.setState({ playbookSet: null })
})

describe('usePlaybooksSync', () => {
  it('hands the parsed playbooks to the orchestrator on mount', async () => {
    renderHook(() => usePlaybooksSync())

    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(1))
    expect(pushed.mock.calls[0][0]).toEqual({
      version: 1,
      playbooks: { direct: { phases: [{ id: 'do', who: 'lead' }] } },
    })
  })

  it('pushes null and logs when the file does not parse', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    read.mockResolvedValue(file('playbooks: [unclosed\n'))
    renderHook(() => usePlaybooksSync())

    await waitFor(() => expect(pushed).toHaveBeenCalledWith(null))
    expect(warn).toHaveBeenCalledWith(
      '[playbooks] the playbooks file does not parse:',
      expect.anything(),
    )
    warn.mockRestore()
  })

  it('pushes again after the editor saves or resets, and when the window gets focus', async () => {
    renderHook(() => usePlaybooksSync())
    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(1))

    read.mockResolvedValue(file(CASCADE))
    act(() => {
      void notifyPlaybooksChanged()
    })
    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(2))
    expect(pushed.mock.calls[1][0]).toMatchObject({ playbooks: { cascade: {} } })

    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(3))
  })

  it('re-reads the file every 30 seconds and pushes only when its text changed', async () => {
    vi.useFakeTimers()
    try {
      renderHook(() => usePlaybooksSync())
      await vi.waitFor(() => expect(pushed).toHaveBeenCalledTimes(1))

      await act(() => vi.advanceTimersByTimeAsync(PLAYBOOKS_RECHECK_MS))
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
      expect(pushed).toHaveBeenCalledTimes(1)

      read.mockResolvedValue(file(CASCADE))
      await act(() => vi.advanceTimersByTimeAsync(PLAYBOOKS_RECHECK_MS))
      await vi.waitFor(() => expect(pushed).toHaveBeenCalledTimes(2))
    } finally {
      vi.useRealTimers()
    }
  })

  it('treats a file that is not text as broken, and still knows its set', async () => {
    read.mockResolvedValue(file(null))
    renderHook(() => usePlaybooksSync())

    await waitFor(() => expect(pushed).toHaveBeenCalledWith(null))
    expect(knownSet()).toBe('custom')
  })

  it('sends the roles of the set in force along with its playbooks', async () => {
    loadProfile()
    read.mockResolvedValue(file(DIRECT, 'lab'))
    renderHook(() => usePlaybooksSync())

    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(1))
    expect(pushed.mock.calls[0][1]?.roles).toEqual(LAB_ROLES)
    expect(knownSet()).toBe('lab')
  })

  it('delivers again when only the set changed', async () => {
    vi.useFakeTimers()
    try {
      renderHook(() => usePlaybooksSync())
      await vi.waitFor(() => expect(pushed).toHaveBeenCalledTimes(1))

      read.mockResolvedValue(file(DIRECT, 'lab'))
      await act(() => vi.advanceTimersByTimeAsync(PLAYBOOKS_RECHECK_MS))
      await vi.waitFor(() => expect(pushed).toHaveBeenCalledTimes(2))
    } finally {
      vi.useRealTimers()
    }
  })

  it('says the file is unreadable only until a first read succeeds', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    read.mockRejectedValueOnce('locked')
    renderHook(() => usePlaybooksSync())
    await waitFor(() => expect(knownSet()).toBe('unreadable'))

    focus()
    await waitFor(() => expect(knownSet()).toBe('custom'))

    read.mockRejectedValueOnce('locked')
    focus()
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(2))
    expect(knownSet()).toBe('custom')
    warn.mockRestore()
  })

  it('drops an older read that arrives after a newer one', async () => {
    let arrive: (value: SkillPlaybooks) => void = () => undefined
    read.mockImplementationOnce(() => new Promise((resolve) => (arrive = resolve)))
    read.mockResolvedValue(file(CASCADE, 'lab'))
    renderHook(() => usePlaybooksSync())

    focus()
    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(1))
    await act(async () => arrive(file(DIRECT, 'alethe')))

    expect(pushed).toHaveBeenCalledTimes(1)
    expect(knownSet()).toBe('lab')
  })

  it('tells whoever announced a change that nothing was delivered', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    renderHook(() => usePlaybooksSync())
    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(1))

    read.mockRejectedValueOnce('locked')
    await expect(notifyPlaybooksChanged()).rejects.toBe('locked')
    pushed.mockRejectedValueOnce('gone')
    await expect(notifyPlaybooksChanged()).rejects.toBe('gone')
    await expect(notifyPlaybooksChanged()).resolves.toBeUndefined()

    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  it('goes back to the set before while the new one is not delivered', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    renderHook(() => usePlaybooksSync())
    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(1))

    read.mockResolvedValue(file(DIRECT, 'lab'))
    pushed.mockRejectedValueOnce('gone').mockRejectedValueOnce('gone')
    await expect(notifyPlaybooksChanged()).rejects.toBe('gone')
    expect(knownSet()).toBe('custom')
    await expect(notifyPlaybooksChanged()).rejects.toBe('gone')
    expect(knownSet()).toBe('custom')

    await notifyPlaybooksChanged()
    expect(knownSet()).toBe('lab')
    warn.mockRestore()
  })

  it('sends the roles of the set before again when the new one is not delivered', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    loadProfile()
    renderHook(() => usePlaybooksSync())
    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(1))
    expect(applied).not.toHaveBeenCalled()

    // An edit made during the delivery was queued with the roles of the set that never arrived.
    read.mockResolvedValue(file(DIRECT, 'lab'))
    pushed.mockRejectedValueOnce('gone')
    await expect(notifyPlaybooksChanged()).rejects.toBe('gone')

    expect(pushed.mock.calls[1][1]?.roles).toEqual(LAB_ROLES)
    expect(applied).toHaveBeenCalledTimes(1)
    expect(applied.mock.calls[0][0].roles).toEqual([])
    warn.mockRestore()
  })

  it('keeps the set of a newer read when an older delivery fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    renderHook(() => usePlaybooksSync())
    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(1))

    let fail: (reason: string) => void = () => undefined
    pushed.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
    read.mockResolvedValueOnce(file(DIRECT, 'lab'))
    const older = notifyPlaybooksChanged()
    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(2))
    read.mockResolvedValue(file(DIRECT, 'alethe'))
    await notifyPlaybooksChanged()
    fail('gone')

    await expect(older).rejects.toBe('gone')
    expect(knownSet()).toBe('alethe')
    warn.mockRestore()
  })

  it('stops listening once unmounted', async () => {
    const { unmount } = renderHook(() => usePlaybooksSync())
    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(1))

    unmount()
    notifyPlaybooksChanged()
    window.dispatchEvent(new Event('focus'))
    await Promise.resolve()
    expect(read).toHaveBeenCalledTimes(1)
  })
})
