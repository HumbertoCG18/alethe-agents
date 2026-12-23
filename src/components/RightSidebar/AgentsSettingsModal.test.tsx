import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { EMPTY_PROJECTS_FILE } from '../../lib/types'
import { useProjectsStore } from '../../stores/projectsStore'
import { useUiStore } from '../../stores/uiStore'
import { AgentsSettingsModal } from './AgentsSettingsModal'

vi.mock('../../lib/tauri/orchestrator', () => ({
  orchestratorCodexModels: vi.fn(async () => []),
}))

beforeEach(() => {
  useProjectsStore.setState({ ...structuredClone(EMPTY_PROJECTS_FILE), hydrated: true })
})

describe('AgentsSettingsModal', () => {
  it('shows one section at a time, picked by its tab', () => {
    render(<AgentsSettingsModal open onClose={() => {}} />)

    expect(screen.getByRole('tab', { name: 'Workers' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('switch', { name: 'Show workers on screen' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add role' })).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: 'Roles' }))

    expect(screen.getByRole('button', { name: 'Add role' })).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'Show workers on screen' })).toBeNull()
  })

  it('names the playbook set on the roles tab', () => {
    useUiStore.setState({ playbookSet: 'custom' })
    render(<AgentsSettingsModal open onClose={() => {}} />)

    fireEvent.click(screen.getByRole('tab', { name: 'Roles' }))

    const panel = screen.getByRole('tabpanel')
    expect(within(panel).getByText('Playbook set: My copy')).toBeTruthy()
    useUiStore.setState({ playbookSet: null })
  })
})
