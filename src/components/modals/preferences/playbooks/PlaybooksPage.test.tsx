import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { onPlaybooksChanged } from '../../../../lib/playbooks/changes'
import {
  readScopedStorage,
  removeScopedStorage,
  writeScopedStorage,
} from '../../../../lib/storageNamespace'
import {
  orchestratorPlaybooks,
  orchestratorResetPlaybooks,
  orchestratorSavePlaybooks,
  type SkillPlaybooks,
} from '../../../../lib/tauri'
import { EMPTY_PROJECTS_FILE } from '../../../../lib/types'
import { useProjectsStore } from '../../../../stores/projectsStore'
import { useUiStore } from '../../../../stores/uiStore'
import { PlaybooksPage } from './PlaybooksPage'

vi.mock('../../../../lib/tauri', async (original) => ({
  ...(await original<typeof import('../../../../lib/tauri')>()),
  orchestratorPlaybooks: vi.fn(),
  orchestratorSavePlaybooks: vi.fn(),
  orchestratorResetPlaybooks: vi.fn(),
  getClaudeUsage: vi.fn(async () => {
    throw new Error('off')
  }),
}))

const BUNDLED = readFileSync(
  resolve(__dirname, '../../../../../src-tauri/assets/skills/alethe/playbooks.yaml'),
  'utf8',
)
const PATH = 'C:/Users/me/AppData/Roaming/Alethe/alethe-playbooks.yaml'

const file = (over: Partial<SkillPlaybooks> = {}): SkillPlaybooks => ({
  text: BUNDLED,
  path: PATH,
  custom: false,
  set: 'alethe',
  hasCopy: false,
  kept: null,
  version: 'v1',
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  removeScopedStorage('playbooks.layout')
  writeScopedStorage('playbooks.mode', 'advanced')
  useProjectsStore.setState({ ...structuredClone(EMPTY_PROJECTS_FILE), hydrated: true })
  removeScopedStorage('playbooks.layout.lab')
  removeScopedStorage('playbooks.layout.custom')
  removeScopedStorage('playbooks.setChosen')
  useUiStore.setState({ notifications: [], playbookSet: null })
  vi.mocked(orchestratorPlaybooks).mockResolvedValue(file())
  vi.mocked(orchestratorSavePlaybooks).mockImplementation(async (text) =>
    file({ text, custom: true, set: 'custom', hasCopy: true, version: 'v2' }),
  )
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 800,
    bottom: 600,
    width: 800,
    height: 600,
    toJSON: () => ({}),
  })
  Element.prototype.setPointerCapture = vi.fn()
})

afterEach(() => vi.restoreAllMocks())

describe('PlaybooksPage', { timeout: 20_000 }, () => {
  it('draws the first playbook and lists every playbook, preset and provider', async () => {
    render(<PlaybooksPage />)

    expect(
      await screen.findByRole('application', { name: 'Flow of the selected playbook' }),
    ).toBeTruthy()
    expect(screen.getAllByText('Complete').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: /Review gate/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Balanced/ })).toBeTruthy()
    expect(screen.getByText('Narrow task?')).toBeTruthy()
    expect(
      screen.getByText('The skill plans with its bundled playbooks. Saving writes your own copy.'),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true)
  })

  it('edits a phase from the flow and saves the playbooks file', async () => {
    const { container } = render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    const build = container.querySelector('[data-node="phase:build"]') as Element
    fireEvent.pointerDown(build, { clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.pointerUp(build, { clientX: 10, clientY: 10, pointerId: 1 })

    const role = await screen.findByRole('textbox', { name: 'Role' })
    fireEvent.change(role, { target: { value: 'implementer' } })

    expect(screen.getByTitle('Unsaved changes')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(orchestratorSavePlaybooks).toHaveBeenCalledTimes(1))
    const saved = vi.mocked(orchestratorSavePlaybooks).mock.calls[0][0]
    expect(saved).toContain('role: implementer')
    expect(saved).not.toMatch(/^routing:/m)
    await waitFor(() => expect(screen.getByText('The skill plans with your copy.')).toBeTruthy())
  })

  it('opens in simple mode with the same canvas and a short settings panel', async () => {
    removeScopedStorage('playbooks.mode')
    const { container } = render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    expect(screen.getByRole('radio', { name: 'Simple' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByRole('button', { name: /Balanced/ })).toBeNull()
    expect(screen.getByText('How much to spend')).toBeTruthy()

    const build = container.querySelector('[data-node="phase:build"]') as Element
    fireEvent.pointerDown(build, { clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.pointerUp(build, { clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.click(await screen.findByRole('radio', { name: 'strong' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(orchestratorSavePlaybooks).toHaveBeenCalledTimes(1))
    const saved = vi.mocked(orchestratorSavePlaybooks).mock.calls[0][0]
    expect(saved).toMatch(/id: build\n\s+role: builder\n\s+tier: strong/)
    expect(readScopedStorage('playbooks.mode')).toBeNull()
  })

  it('adds a block, refuses to save while it is loose, and deletes it', async () => {
    render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    fireEvent.click(screen.getByRole('button', { name: 'Model price' }))
    expect((await screen.findAllByText('model over $5/1M input')).length).toBeGreaterThan(0)
    expect(screen.getByText('Problems to fix before saving: 1')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true)
    expect(
      screen.getAllByText('Not connected to the flow, so it is left out.').length,
    ).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'Delete decision' }))
    expect(screen.queryByText('model over $5/1M input')).toBeNull()
    expect(screen.queryByText('Problems to fix before saving: 1')).toBeNull()
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false)
  })

  it('starts a new playbook from a lead step to the result', async () => {
    render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    fireEvent.click(screen.getByRole('button', { name: 'New playbook' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(orchestratorSavePlaybooks).toHaveBeenCalledTimes(1))
    const saved = vi.mocked(orchestratorSavePlaybooks).mock.calls[0][0]
    expect(saved).toContain(
      '  custom-1:\n    name: "New playbook"\n    phases:\n      - { id: plan, role: planner, who: lead, tier: strong, then: done }',
    )
  })

  it('changes a rule for every role on the active profile only', async () => {
    render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    fireEvent.click(screen.getByRole('button', { name: /savings/ }))
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    fireEvent.click(screen.getByRole('button', { name: 'Make Savings the active profile' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit rules for every role' }))
    const threshold = screen.getByRole('spinbutton', { name: 'Tokens low at %' })
    fireEvent.change(threshold, { target: { value: '60' } })
    fireEvent.blur(threshold)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(orchestratorSavePlaybooks).toHaveBeenCalledTimes(1))
    const saved = vi.mocked(orchestratorSavePlaybooks).mock.calls[0][0]
    expect(saved).toContain('profile: savings')
    expect(saved).toContain('quota: { criticalThreshold: 60, stopAt: 90 }')
    expect(saved).toMatch(/quota:\n {2}criticalThreshold: 80/)
  })

  it('previews a profile without editing the file', async () => {
    render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    fireEvent.click(screen.getByRole('button', { name: /aggressive/ }))
    expect(screen.queryByTitle('Unsaved changes')).toBeNull()
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true)
  })

  it('refuses a custom model name the skill would reject', async () => {
    const { container } = render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    const build = container.querySelector('[data-node="phase:build"]') as Element
    fireEvent.pointerDown(build, { clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.pointerUp(build, { clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.click((await screen.findAllByRole('button', { name: 'Model' }))[0])
    fireEvent.change(screen.getByRole('textbox', { name: 'Model' }), {
      target: { value: '4o mini' },
    })
    fireEvent.click(screen.getByRole('option', { name: 'Use “4o mini”' }))

    expect(screen.getByRole('alert').textContent).toContain('“4o mini” is not a valid model name')
    expect(screen.queryByTitle('Unsaved changes')).toBeNull()
  })

  it('points at the playbook that blocks saving', async () => {
    render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    fireEvent.click(screen.getByRole('button', { name: 'Model price' }))
    fireEvent.click(screen.getByRole('button', { name: /Review gate/ }))
    expect(screen.getByText('Problems in:')).toBeTruthy()
    expect(screen.getAllByTitle('Has problems to fix')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Complete' }))
    expect(screen.getByText('Problems to fix before saving: 1')).toBeTruthy()
  })

  it('shows the app routing read-only with a way to its settings', async () => {
    const openOrchestration = vi.fn()
    render(<PlaybooksPage onOpenOrchestration={openOrchestration} />)
    await screen.findByText('Narrow task?')

    fireEvent.click(screen.getByRole('button', { name: /Balanced/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open Orchestration settings' }))
    expect(openOrchestration).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true)
  })

  it('resets a broken file to the bundled playbooks', async () => {
    vi.mocked(orchestratorPlaybooks).mockResolvedValueOnce(
      file({ text: 'a: [', custom: true, set: 'custom', hasCopy: true }),
    )
    vi.mocked(orchestratorResetPlaybooks).mockResolvedValueOnce(
      file({ custom: true, set: 'custom', hasCopy: true }),
    )
    render(<PlaybooksPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Reset to bundled playbooks' }))
    fireEvent.click(screen.getByRole('button', { name: 'Replace with bundled' }))

    await waitFor(() => expect(orchestratorResetPlaybooks).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('Narrow task?')).toBeTruthy()
  })

  it('keeps a dragged layout only once it is saved', async () => {
    vi.stubGlobal(
      'PointerEvent',
      class extends MouseEvent {
        pointerId: number
        constructor(type: string, init: PointerEventInit = {}) {
          super(type, init)
          this.pointerId = init.pointerId ?? 0
        }
      },
    )
    const { container } = render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    const build = container.querySelector('[data-node="phase:build"]') as Element
    fireEvent.pointerDown(build, { clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.pointerMove(build, { clientX: 60, clientY: 40, pointerId: 1 })
    fireEvent.pointerUp(build, { clientX: 60, clientY: 40, pointerId: 1 })
    expect(readScopedStorage('playbooks.layout')).toBeNull()
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(orchestratorSavePlaybooks).not.toHaveBeenCalled()
    expect(readScopedStorage('playbooks.layout')).toContain('phase:build')
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true)
    vi.unstubAllGlobals()
  })

  it('says why the file could not be read', async () => {
    vi.mocked(orchestratorPlaybooks).mockResolvedValue(
      file({ text: 'a: [', custom: true, set: 'custom', hasCopy: true }),
    )
    render(<PlaybooksPage />)
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Could not read the playbooks: line 1:',
    )
  })
})

/** A backend whose set in force changes when the screen asks for another. */
function backend(start: Partial<SkillPlaybooks> = {}, switched: Partial<SkillPlaybooks> = {}) {
  let current = file(start)
  vi.mocked(orchestratorPlaybooks).mockImplementation(async (select) => {
    if (!select) return current
    current = file({ ...current, set: select, custom: select !== 'alethe' })
    return { ...current, ...switched }
  })
}

const selector = () => screen.getByRole('button', { name: 'Playbook set' })

function choose(name: string) {
  fireEvent.click(selector())
  fireEvent.click(screen.getByRole('option', { name }))
}

const toasts = () => useUiStore.getState().notifications.map((n) => `${n.title} | ${n.body}`)

function editBuildRole(container: HTMLElement) {
  const build = container.querySelector('[data-node="phase:build"]') as Element
  fireEvent.pointerDown(build, { clientX: 10, clientY: 10, pointerId: 1 })
  fireEvent.pointerUp(build, { clientX: 10, clientY: 10, pointerId: 1 })
  fireEvent.change(screen.getByRole('textbox', { name: 'Role' }), {
    target: { value: 'implementer' },
  })
}

describe('playbook set selector', { timeout: 20_000 }, () => {
  let unsubscribe = () => {}
  afterEach(() => unsubscribe())

  it.each(['simple', 'advanced'])('offers My copy only once there is one (%s)', async (mode) => {
    writeScopedStorage('playbooks.mode', mode)
    render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    fireEvent.click(selector())
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Alethe (original)',
      'Lab',
    ])
    expect(screen.getByText(/Your first saved edit becomes My copy/)).toBeTruthy()
  })

  it.each(['simple', 'advanced'])('lists the three sets (%s)', async (mode) => {
    writeScopedStorage('playbooks.mode', mode)
    backend({ hasCopy: true })
    render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    fireEvent.click(selector())
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Alethe (original)',
      'Lab',
      'My copy',
    ])
    expect(screen.getByText(/^Comes with Alethe .* To edit, choose My copy/)).toBeTruthy()
  })

  it('stays off until the new set is delivered, then reloads', async () => {
    backend()
    let deliver = () => {}
    unsubscribe = onPlaybooksChanged(() => new Promise<void>((resolve) => (deliver = resolve)))
    render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    choose('Lab')

    await waitFor(() => expect(orchestratorPlaybooks).toHaveBeenCalledWith('lab'))
    expect(selector().hasAttribute('disabled')).toBe(true)
    expect(selector().textContent).toContain('Alethe (original)')
    // An edit made now would be lost in the reload, so there is nothing to edit.
    expect(screen.queryByText('Narrow task?')).toBeNull()

    await act(async () => deliver())

    await waitFor(() => expect(selector().textContent).toContain('Lab'))
    expect(selector().hasAttribute('disabled')).toBe(false)
    expect(screen.getByText(/it stops receiving the new version/)).toBeTruthy()
    expect(screen.getByText('The skill plans with the Lab playbooks.')).toBeTruthy()
    expect(readScopedStorage('playbooks.setChosen')).toBe('1')
    expect(toasts()).toEqual([])
  })

  it('keeps the selector where it was when the file cannot be switched', async () => {
    vi.mocked(orchestratorPlaybooks).mockImplementation(async (select) => {
      if (select) throw 'playbook_set_missing'
      return file({ hasCopy: true })
    })
    render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    choose('My copy')

    await waitFor(() =>
      expect(toasts()).toEqual([
        'Could not switch the playbook set | There is no stored copy of yours to switch to.',
      ]),
    )
    expect(selector().textContent).toContain('Alethe (original)')
    expect(selector().hasAttribute('disabled')).toBe(false)
    expect(screen.getByText('Narrow task?')).toBeTruthy()
    expect(readScopedStorage('playbooks.setChosen')).toBeNull()
  })

  it('shows what is on disk when only the delivery fails', async () => {
    backend()
    unsubscribe = onPlaybooksChanged(() => Promise.reject(new Error('offline')))
    render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    choose('Lab')

    await waitFor(() => expect(selector().textContent).toContain('Lab'))
    expect(toasts()).toEqual([
      'Set switched, but not delivered yet | Leads keep the previous set until the next read, within 30 seconds: offline',
    ])
  })

  it('says where an older stored copy was kept', async () => {
    backend({}, { kept: 'C:/Alethe/alethe-playbooks.custom.1.yaml' })
    render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')

    choose('Lab')

    await waitFor(() =>
      expect(toasts()).toEqual([
        'An earlier stored copy was kept | C:/Alethe/alethe-playbooks.custom.1.yaml',
      ]),
    )
  })

  it.each([
    ['playbook_set_changed', 'The playbooks file was changed outside this screen.'],
    ['playbook_copy_exists', 'Alethe (original) is never written and My copy is already stored.'],
  ])('keeps the edit on screen when saving is refused with %s', async (code, message) => {
    vi.mocked(orchestratorSavePlaybooks).mockRejectedValueOnce(code)
    const { container } = render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')
    editBuildRole(container)

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(toasts()).toHaveLength(1))
    expect(toasts()[0]).toContain(message)
    expect(toasts()[0]).not.toContain(code)
    expect(screen.getByTitle('Unsaved changes')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(screen.queryByTitle('Unsaved changes')).toBeNull())
    expect(orchestratorPlaybooks).toHaveBeenCalledTimes(2)
  })

  it('takes no edit while Discard reads the file again', async () => {
    const { container } = render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')
    editBuildRole(container)
    let answer: (read: SkillPlaybooks) => void = () => {}
    vi.mocked(orchestratorPlaybooks).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))

    expect(screen.queryByText('Narrow task?')).toBeNull()
    await act(async () => answer(file()))
    expect(screen.getByText('Narrow task?')).toBeTruthy()
    expect(screen.queryByTitle('Unsaved changes')).toBeNull()
  })

  it('does not let the original be saved over a stored copy, and says why', async () => {
    backend({ hasCopy: true })
    const { container } = render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')
    editBuildRole(container)

    const save = screen.getByRole('button', { name: 'Save' })
    expect(save.hasAttribute('disabled')).toBe(true)
    expect(save.getAttribute('title')).toContain('My copy is already stored')
  })

  it('keeps an edit made while saving as unsaved, and saves it over the answer', async () => {
    let answer: (saved: SkillPlaybooks) => void = () => {}
    vi.mocked(orchestratorSavePlaybooks).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    )
    const { container } = render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')
    editBuildRole(container)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    fireEvent.change(screen.getByRole('textbox', { name: 'Role' }), {
      target: { value: 'second' },
    })
    await act(async () =>
      answer(file({ custom: true, set: 'custom', hasCopy: true, version: 'v2' })),
    )

    expect(screen.getByTitle('Unsaved changes')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.queryByTitle('Unsaved changes')).toBeNull())
    const [first, second] = vi.mocked(orchestratorSavePlaybooks).mock.calls
    expect(first[1]).toBe('v1')
    expect(second[0]).toContain('role: second')
    expect(second[1]).toBe('v2')
  })

  it('keeps an edit that leaves the text alone unsaved when made while saving', async () => {
    let answer: (saved: SkillPlaybooks) => void = () => {}
    vi.mocked(orchestratorSavePlaybooks).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    )
    const { container } = render(<PlaybooksPage />)
    await screen.findByText('Narrow task?')
    editBuildRole(container)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    // A flow whose start leads nowhere keeps its last phases, so the text does not change.
    const start = container.querySelector('[data-edge^="edge:start|"]') as Element
    fireEvent.pointerDown(start, { clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.pointerUp(start, { clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.keyDown(screen.getByRole('application'), { key: 'Delete' })
    await act(async () => answer(file({ custom: true, set: 'custom', hasCopy: true })))

    expect(container.querySelector('[data-edge^="edge:start|"]')).toBeNull()
    expect(screen.getByTitle('Unsaved changes')).toBeTruthy()
  })

  it('shows My copy for a file that is not text, and restores it', async () => {
    vi.mocked(orchestratorPlaybooks).mockResolvedValueOnce(
      file({ text: null, custom: true, set: 'custom', hasCopy: true, version: 'utf16' }),
    )
    vi.mocked(orchestratorResetPlaybooks).mockResolvedValueOnce(file())
    render(<PlaybooksPage />)

    expect((await screen.findByRole('alert')).textContent).toContain('not text the app can read')
    expect(selector().textContent).toContain('My copy')
    expect(screen.queryByRole('button', { name: 'Copy current file' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reset to bundled playbooks' }))
    fireEvent.click(screen.getByRole('button', { name: 'Replace with bundled' }))

    await waitFor(() => expect(orchestratorResetPlaybooks).toHaveBeenCalledWith('utf16'))
  })

  it('restores a broken Lab to the bundled Lab', async () => {
    vi.mocked(orchestratorPlaybooks).mockResolvedValueOnce(
      file({ text: 'a: [', custom: true, set: 'lab', version: 'broken-lab' }),
    )
    vi.mocked(orchestratorResetPlaybooks).mockResolvedValueOnce(file())
    render(<PlaybooksPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'Reset to the bundled Lab' }))
    expect(screen.getByText(/replaces the Lab file/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Replace with the bundled Lab' }))

    await waitFor(() => expect(orchestratorResetPlaybooks).toHaveBeenCalledWith('broken-lab'))
  })

  it('offers only a retry when the file cannot be read at all', async () => {
    vi.mocked(orchestratorPlaybooks).mockRejectedValueOnce('locked')
    render(<PlaybooksPage />)

    expect((await screen.findByRole('alert')).textContent).toContain('locked')
    expect(screen.queryByRole('button', { name: 'Playbook set' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reset to bundled playbooks' })).toBeNull()
  })
})
