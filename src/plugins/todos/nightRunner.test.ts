import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { USAGE_FALLBACK_THRESHOLD } from '../../lib/agentCanvasConfig'
import { DEFAULT_NIGHT_SETTINGS, type NightSettings } from '../../lib/nightScheduler'
import type { PluginStorage } from '../../lib/plugins'
import { EMPTY_PROJECTS_FILE } from '../../lib/types'
import { useProjectsStore } from '../../stores/projectsStore'
import { useTerminalsStore } from '../../stores/terminalsStore'
import { useUiStore } from '../../stores/uiStore'

const fs = vi.hoisted(() => ({
  files: new Map<string, string>(),
  onChange: null as ((path: string) => void) | null,
  usage: 10,
  /** A usage read waits on this while it is set. */
  usageGate: null as Promise<void> | null,
  usageFails: false,
}))

type ScriptOutput = { code: number; stdout: string }
/**
 * A fake lab `campanhas.py` for the night calls (agent-workflow-lab#1087): the flag, the
 * coordinator lock as the real script keeps them, and answers queued per action to replace its own.
 */
const script = vi.hoisted(() => {
  const out = (code: number, stdout: string): ScriptOutput => ({ code, stdout })
  const s = {
    calls: [] as string[],
    flag: false,
    holder: null as string | null,
    livre: ['N-01'] as string[],
    cand: [] as string[],
    queue: {} as Record<string, (ScriptOutput | Error)[]>,
    /** Runs before each call, as another session would between two of ours. */
    before: null as ((acao: string) => void) | null,
    tomar(quem?: string) {
      if (!quem) return out(2, 'Recusado: sem identidade de coordenador')
      if (!s.flag) return out(1, 'Recusado: noite desligada')
      if (s.holder && s.holder !== quem) {
        return out(1, `Recusado: a noite já tem coordenador: ${s.holder} desde 23:00`)
      }
      s.holder = quem
      return out(0, `coordenador: ${quem} até 11:30`)
    },
    run(acao: string, quem?: string): ScriptOutput {
      s.before?.(acao)
      s.calls.push(quem ? `${acao} ${quem}` : acao)
      const queued = s.queue[acao]?.shift()
      if (queued instanceof Error) throw queued
      if (queued) return queued
      switch (acao) {
        case 'noite-flag estado':
          return s.flag ? out(0, 'noite ligada até 11:30') : out(1, 'noite desligada')
        case 'noite-flag ligar':
          if (!s.flag) s.holder = null
          s.flag = true
          return out(0, 'noite ligada até 11:30; checklist: references/noite.md')
        case 'noite-flag desligar':
          s.flag = false
          s.holder = null
          return out(0, 'noite desligada')
        case 'coordenador tomar':
          return s.tomar(quem)
        case 'listar --noite':
          return out(
            0,
            ['Para a noite:', ...s.livre.map((id) => `  ${id}  pronta  livre  T`)].join('\n'),
          )
        case 'selecionar --dry-run':
          return out(0, s.cand.map((id) => `${id} dry-run: abriria a issue`).join('\n'))
      }
      return out(2, `ação desconhecida: ${acao}`)
    },
  }
  return s
})

vi.mock('../../lib/terminalLifecycle', () => ({ cleanupPtys: vi.fn() }))
vi.mock('../../lib/claudeUsageCache', () => ({
  getCachedClaudeUsage: vi.fn(async () => {
    await fs.usageGate
    if (fs.usageFails) throw 'API returned 429 Too Many Requests'
    return {
      five_hour: { utilization: fs.usage, resets_at: '' },
      seven_day: { utilization: 0, resets_at: '' },
    }
  }),
}))
vi.mock('../../lib/tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/tauri')>()),
  worktreeCheckouts: vi.fn(async (path: string) => ({
    main: path,
    worktrees: [{ path, branch: 'dev', lastCommitMs: null }],
  })),
  readTextFile: vi.fn(async (path: string) => {
    const text = fs.files.get(path)
    if (text === undefined) throw new Error('file not found')
    return text
  }),
  watchFile: vi.fn(async () => {}),
  unwatchFile: vi.fn(async () => {}),
  listenFileChanged: vi.fn(async (handler: (path: string) => void) => {
    fs.onChange = handler
    return () => {
      fs.onChange = null
    }
  }),
  findRelativePath: vi.fn(async () => null),
  listDirectory: vi.fn(async (path: string) =>
    [...fs.files.keys()]
      .filter((file) => file.startsWith(`${path}\\`) && !file.slice(path.length + 1).includes('\\'))
      .map((file) => ({ name: file.slice(path.length + 1), path: file, is_dir: false, size: 0 })),
  ),
  labNight: vi.fn(async (_lab: string, _cwd: string, acao: string, quem?: string) =>
    script.run(acao, quem),
  ),
  writePty: vi.fn(async () => {}),
  // The write command's contract: replace the file only while it is still the text read.
  campaignRegistryWrite: vi.fn(async (path: string, expected: string, content: string) => {
    if ((fs.files.get(path) ?? '') !== expected) throw 'conflict'
    fs.files.set(path, content)
    return content
  }),
}))

import { getCachedClaudeUsage } from '../../lib/claudeUsageCache'
import { campaignRegistryWrite, labNight, watchFile, writePty } from '../../lib/tauri'
import { cleanupPtys } from '../../lib/terminalLifecycle'
import { startNightRunner } from './nightRunner'
import { hydrateTodos, type NightRun, resetTodosStoreForTests, useTodosStore } from './store'

const REPO = 'C:\\repo'
const OTHER = 'C:\\other'
const registryOf = (main: string) => `${main}\\.workflow\\campanhas.json`
const diaryOf = (main: string, night = '2026-10-03') =>
  `${main}\\.workflow\\local\\noites\\${night}.json`

/** A local time on 2026-10-03 (or the given day). */
const at = (clock: string, day = 3) => {
  const [hours, minutes] = clock.split(':').map(Number)
  return new Date(2026, 9, day, hours, minutes)
}

function writeRegistry(main: string, ids: string[]) {
  fs.files.set(
    registryOf(main),
    JSON.stringify({
      campanhas: [
        {
          id: 'N',
          titulo: 'Night',
          prioridade: 1,
          janela: 'noite',
          tarefas: ids.map((id) => ({ id, titulo: `Task ${id}`, estado: 'pronta' })),
        },
      ],
    }),
  )
}

/** Appends an entry to a diary, as `campanhas.py noite` does, and reports the change. */
function record(main: string, task: string, result: string, hora: string, notify = true) {
  const path = diaryOf(main)
  const diary = JSON.parse(fs.files.get(path) ?? '{"data":"2026-10-03","entradas":[]}')
  diary.entradas.push({ tarefa: task, resultado: result, resumo: 'r', evidencia: '', hora })
  fs.files.set(path, JSON.stringify(diary))
  if (notify) fs.onChange?.(path)
}

const entries = (main = REPO) =>
  (JSON.parse(fs.files.get(diaryOf(main)) ?? '{"entradas":[]}') as { entradas: unknown[] }).entradas

function addProject(name: string, defaultCwd: string, settings: Partial<NightSettings> = {}) {
  const project = useProjectsStore.getState().createProject({ name, defaultCwd })
  useTodosStore.getState().setNightSettings(project.id, nightOn(settings))
  return project.id
}

const nightOn = (settings: Partial<NightSettings> = {}): NightSettings => ({
  ...DEFAULT_NIGHT_SETTINGS,
  enabled: true,
  ...settings,
})

/** The night agents' terminals: every Claude tab opened for a campaign. */
const agents = () =>
  useProjectsStore
    .getState()
    .projects.flatMap((project) =>
      project.terminals.flatMap((terminal) =>
        terminal.tabs
          .filter((tab) => tab.type === 'claude' && tab.campaignId)
          .map((tab) => ({ projectId: project.id, terminal, tab })),
      ),
    )

const current = () => useTodosStore.getState().nightRun.current
const nightOf = (projectId: string) => useTodosStore.getState().nightRun.nights[projectId]

let runner: ReturnType<typeof startNightRunner> | null = null

/** Starts the runner and lets its first check end. */
async function start() {
  runner = startNightRunner()
  await runner.idle()
  return runner
}

/** Moves the clock; only the runner's own timers run checks, and each is let end. */
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms)
  await runner!.idle()
}

/** Lets microtasks run until `done` holds. */
async function until(done: () => boolean) {
  for (let turn = 0; turn < 200 && !done(); turn += 1) await Promise.resolve()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(at('23:30'))
  fs.files.clear()
  fs.onChange = null
  fs.usage = 10
  fs.usageGate = null
  fs.usageFails = false
  Object.assign(script, {
    calls: [],
    flag: false,
    holder: null,
    livre: ['N-01'],
    cand: [],
    queue: {},
    before: null,
  })
  useTerminalsStore.setState({ byPtyId: {} })
  resetTodosStoreForTests()
  useProjectsStore.setState({ ...structuredClone(EMPTY_PROJECTS_FILE), hydrated: true })
  useUiStore.setState({ activeView: 'workspace' })
})

afterEach(() => {
  runner?.stop()
  runner = null
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('night runner', () => {
  it('starts the first free night task in a fresh Claude tab, in auto permission mode', async () => {
    const projectId = addProject('App', REPO)
    writeRegistry(REPO, ['N-01', 'N-02'])
    await start()

    const [agent] = agents()
    expect(agents()).toHaveLength(1)
    expect(agent.tab.cwd).toBe(REPO)
    expect(agent.tab.campaignId).toBe('N')
    expect(agent.tab.extraArgs).toEqual(['--permission-mode', 'auto'])
    expect(agent.tab.initialInput).toContain('para a tarefa N-01 da campanha N')
    expect(agent.tab.initialInput).toContain(`registro ${registryOf(REPO)}`)
    // A plain tab: unlike Open, no orchestration board is opened next to it.
    const [project] = useProjectsStore.getState().projects
    expect(project.terminals).toHaveLength(1)
    expect(project.paneGroups ?? []).toEqual([])
    expect(current()).toEqual({
      projectId,
      campaignId: 'N',
      taskId: 'N-01',
      terminalId: agent.terminal.id,
      tabId: agent.tab.id,
      startedAt: at('23:30').getTime(),
      deadline: at('01:00', 4).getTime(),
    })
    expect(nightOf(projectId)?.attempted).toEqual(['N-01'])
    expect(watchFile).toHaveBeenCalledWith(diaryOf(REPO))
  })

  it('opens the night tab without leaving the view the user is on', async () => {
    addProject('App', REPO)
    writeRegistry(REPO, ['N-01'])
    useUiStore.getState().setActiveView('home')
    await start()
    expect(agents()).toHaveLength(1)
    expect(useUiStore.getState().activeView).toBe('home')
  })

  it('runs nothing with Modo noite off, outside the window, or without a free night task', async () => {
    const projectId = addProject('App', REPO, { enabled: false })
    writeRegistry(REPO, ['N-01'])
    await start()
    expect(agents()).toHaveLength(0)

    vi.setSystemTime(at('20:00'))
    useTodosStore.getState().setNightSettings(projectId, nightOn())
    await runner!.idle()
    expect(agents()).toHaveLength(0)
    expect(nightOf(projectId)).toBeUndefined()

    vi.setSystemTime(at('23:30'))
    record(REPO, 'N-01', 'ok', '23:00')
    await advance(60_000)
    expect(agents()).toHaveLength(0)
    expect(nightOf(projectId)?.stopped).toBe('none')
  })

  it('sees the task done in the diary, closes its tab, rests 30 s and starts the next', async () => {
    addProject('App', REPO)
    writeRegistry(REPO, ['N-01', 'N-02'])
    await start()

    vi.setSystemTime(at('23:41'))
    record(REPO, 'N-01', 'aguarda-voce', '23:41')
    await runner!.idle()
    expect(agents()).toHaveLength(0)
    expect(current()).toBeNull()

    await advance(29_000)
    expect(agents()).toHaveLength(0)
    await advance(1_000)
    expect(agents().map((agent) => agent.tab.initialInput)).toEqual([
      expect.stringContaining('tarefa N-02'),
    ])
  })

  it('records a task that never wrote its line as parou at the time limit', async () => {
    addProject('App', REPO)
    writeRegistry(REPO, ['N-01', 'N-02'])
    await start()

    await advance(89 * 60_000)
    expect(agents()).toHaveLength(1)
    expect(campaignRegistryWrite).not.toHaveBeenCalled()

    await advance(60_000)
    expect(campaignRegistryWrite).toHaveBeenCalledWith(diaryOf(REPO), '', expect.any(String))
    expect(JSON.parse(fs.files.get(diaryOf(REPO))!)).toEqual({
      data: '2026-10-03',
      entradas: [
        {
          tarefa: 'N-01',
          resultado: 'parou',
          resumo: 'tempo esgotado no agendador (90 min)',
          evidencia: '',
          hora: '01:00',
        },
      ],
    })
    expect(agents()).toHaveLength(0)
    expect(current()).toBeNull()
    expect(Object.values(useTodosStore.getState().nightRun.nights)[0]).toMatchObject({
      started: 1,
      failures: 1,
    })
  })

  it('keeps the deadline set at the start: later settings neither extend nor cancel it', async () => {
    const projectId = addProject('App', REPO)
    writeRegistry(REPO, ['N-01'])
    await start()
    useTodosStore
      .getState()
      .setNightSettings(
        projectId,
        nightOn({ enabled: false, end: '00:00', maxMinutesPerTask: 600 }),
      )
    await runner!.idle()

    await advance(89 * 60_000)
    expect(agents()).toHaveLength(1)
    await advance(60_000)
    expect(agents()).toHaveLength(0)
    expect(entries()).toEqual([
      expect.objectContaining({
        resultado: 'parou',
        resumo: 'tempo esgotado no agendador (90 min)',
      }),
    ])
  })

  it('never starts a task once the settings or the clock changed during the usage read', async () => {
    const projectId = addProject('App', REPO)
    writeRegistry(REPO, ['N-01'])
    let release!: () => void
    fs.usageGate = new Promise((resolve) => (release = resolve))
    runner = startNightRunner()
    await until(() => vi.mocked(getCachedClaudeUsage).mock.calls.length > 0)
    vi.setSystemTime(at('07:00', 4))
    release()
    await runner.idle()
    expect(agents()).toHaveLength(0)
    expect(current()).toBeNull()

    // The same with Modo noite turned off meanwhile.
    vi.setSystemTime(at('23:30'))
    fs.usageGate = new Promise((resolve) => (release = resolve))
    vi.mocked(getCachedClaudeUsage).mockClear()
    void runner.tick()
    await until(() => vi.mocked(getCachedClaudeUsage).mock.calls.length > 0)
    useTodosStore.getState().setNightSettings(projectId, nightOn({ enabled: false }))
    release()
    await runner.idle()
    expect(agents()).toHaveLength(0)
  })

  it('stops at the task maximum', async () => {
    const projectId = addProject('App', REPO, { maxTasks: 1 })
    writeRegistry(REPO, ['N-01', 'N-02'])
    await start()
    record(REPO, 'N-01', 'ok', '23:30')
    await runner!.idle()
    await advance(30_000)
    expect(agents()).toHaveLength(0)
    expect(nightOf(projectId)?.stopped).toBe('max')
  })

  it('ends the night after two failed or stopped tasks in a row', async () => {
    const projectId = addProject('App', REPO)
    writeRegistry(REPO, ['N-01', 'N-02', 'N-03'])
    await start()
    record(REPO, 'N-01', 'falhou', '23:30')
    await runner!.idle()
    await advance(30_000)
    expect(agents()[0].tab.initialInput).toContain('tarefa N-02')

    vi.setSystemTime(at('23:45'))
    record(REPO, 'N-02', 'parou', '23:45')
    await runner!.idle()
    await advance(30_000)
    expect(agents()).toHaveLength(0)
    expect(nightOf(projectId)).toMatchObject({ started: 2, failures: 2, stopped: 'failures' })
  })

  it('stops when Claude’s usage reaches the fallback threshold, from the shared cache', async () => {
    const projectId = addProject('App', REPO)
    writeRegistry(REPO, ['N-01'])
    fs.usage = USAGE_FALLBACK_THRESHOLD
    await start()
    expect(getCachedClaudeUsage).toHaveBeenCalled()
    expect(agents()).toHaveLength(0)
    expect(nightOf(projectId)?.stopped).toBe('quota')
  })

  it('starts anyway when the usage cannot be read, and says so', async () => {
    addProject('App', REPO)
    writeRegistry(REPO, ['N-01'])
    fs.usageFails = true
    await start()
    expect(agents()).toHaveLength(1)
    expect(current()?.quotaUnread).toBe(true)
  })

  it('never takes a task again tonight after its diary line could not be written', async () => {
    const projectId = addProject('App', REPO)
    writeRegistry(REPO, ['N-01', 'N-02'])
    vi.mocked(campaignRegistryWrite)
      .mockRejectedValueOnce('registry in use')
      .mockRejectedValueOnce('registry in use')
    await start()

    await advance(90 * 60_000)
    // One more try at the next check, with the tab still open.
    expect(agents()).toHaveLength(1)
    expect(current()?.pendingStop).toBe('tempo esgotado no agendador (90 min)')
    await advance(60_000)
    expect(agents()).toHaveLength(0)
    expect(current()).toBeNull()
    expect(nightOf(projectId)?.stopped).toBe('diary')

    // Reconsidered after a settings change: N-01 has no diary line but was attempted.
    useTodosStore.getState().setNightSettings(projectId, nightOn({ maxTasks: 6 }))
    await advance(30_000)
    expect(agents().map((agent) => agent.tab.initialInput)).toEqual([
      expect.stringContaining('tarefa N-02'),
    ])
  })

  it('takes a line the agent wrote while the stop was being recorded, not parou', async () => {
    const projectId = addProject('App', REPO)
    writeRegistry(REPO, ['N-01'])
    vi.mocked(campaignRegistryWrite).mockImplementationOnce(async () => {
      // campanhas.py noite gets the lock first.
      record(REPO, 'N-01', 'ok', '01:00', false)
      throw 'conflict'
    })
    await start()
    await advance(90 * 60_000)
    expect(entries()).toEqual([expect.objectContaining({ tarefa: 'N-01', resultado: 'ok' })])
    expect(nightOf(projectId)?.failures).toBe(0)
    expect(agents()).toHaveLength(0)
  })

  it('closes only the night tab, never a tab the user added to its terminal', async () => {
    const projectId = addProject('App', REPO)
    writeRegistry(REPO, ['N-01'])
    await start()
    const store = useProjectsStore.getState()
    const { terminal, tab } = agents()[0]
    const mine = store.createSubTab(projectId, terminal.id, { type: 'shell', cwd: REPO })
    store.setSubTabPtyId(projectId, terminal.id, tab.id, 'pty-night')
    store.setSubTabPtyId(projectId, terminal.id, mine.id, 'pty-mine')

    record(REPO, 'N-01', 'ok', '23:30')
    await runner!.idle()
    const left = useProjectsStore
      .getState()
      .projects[0].terminals.find((item) => item.id === terminal.id)
    expect(left?.tabs.map((item) => item.id)).toEqual([mine.id])
    expect(vi.mocked(cleanupPtys).mock.calls).toEqual([[['pty-night']]])
  })

  it('persists the start before it opens the tab, and opens none when that fails', async () => {
    let release!: () => void
    let fail = false
    const saved: unknown[] = []
    const storage = {
      read: async () => ({}),
      set: vi.fn((key: string, value: unknown) => {
        if (key !== 'nightRun') return Promise.resolve()
        saved.push(value)
        if (fail) return Promise.reject(new Error('disk full'))
        return saved.length === 1
          ? new Promise<void>((resolve) => (release = resolve))
          : Promise.resolve()
      }),
    } as unknown as PluginStorage
    await hydrateTodos(storage, { todos: [], storagePath: '' })
    const projectId = addProject('App', REPO)
    writeRegistry(REPO, ['N-01', 'N-02'])
    runner = startNightRunner()

    await until(() => saved.length > 0)
    expect(saved[0]).toMatchObject({
      current: { taskId: 'N-01', terminalId: null, tabId: null },
      nights: { [projectId]: { attempted: ['N-01'], started: 1 } },
    })
    expect(agents()).toHaveLength(0)
    release()
    await runner.idle()
    expect(agents()).toHaveLength(1)

    fail = true
    record(REPO, 'N-01', 'ok', '23:30')
    await runner.idle()
    await advance(30_000)
    expect(agents()).toHaveLength(0)
    expect(current()).toBeNull()
  })

  it('after a restart, records the task it was running as parou and goes on', async () => {
    const projectId = addProject('App', REPO)
    writeRegistry(REPO, ['N-01', 'N-02'])
    const terminal = useProjectsStore.getState().createTerminal(projectId, {
      name: 'N-01',
      cwd: REPO,
      firstTab: { type: 'claude', cwd: REPO, campaignId: 'N' },
    })
    void useTodosStore.getState().setNightRun({
      current: {
        projectId,
        campaignId: 'N',
        taskId: 'N-01',
        terminalId: terminal.id,
        tabId: terminal.tabs[0].id,
        startedAt: at('23:10').getTime(),
        deadline: at('00:40', 4).getTime(),
      },
      nights: {
        [projectId]: {
          night: '2026-10-03',
          started: 1,
          failures: 0,
          stopped: null,
          attempted: ['N-01'],
        },
      },
    })
    await start()

    expect(entries()).toEqual([
      expect.objectContaining({ tarefa: 'N-01', resultado: 'parou', resumo: 'Alethe reiniciado' }),
    ])
    expect(agents()).toHaveLength(0)
    await advance(30_000)
    expect(agents()[0].tab.initialInput).toContain('tarefa N-02')
  })

  it('after a restart, takes the result the task already wrote', async () => {
    const projectId = addProject('App', REPO)
    writeRegistry(REPO, ['N-01'])
    record(REPO, 'N-01', 'ok', '23:20')
    void useTodosStore.getState().setNightRun({
      current: {
        projectId,
        campaignId: 'N',
        taskId: 'N-01',
        terminalId: null,
        tabId: null,
        startedAt: at('23:10').getTime(),
        deadline: at('00:40', 4).getTime(),
      },
      nights: {
        [projectId]: {
          night: '2026-10-03',
          started: 1,
          failures: 1,
          stopped: null,
          attempted: ['N-01'],
        },
      },
    })
    await start()
    expect(campaignRegistryWrite).not.toHaveBeenCalled()
    expect(nightOf(projectId)?.failures).toBe(0)
  })

  it('never runs two night agents at once, across projects and overlapping checks', async () => {
    addProject('App', REPO)
    addProject('Other', OTHER)
    writeRegistry(REPO, ['N-01'])
    writeRegistry(OTHER, ['N-01'])
    runner = startNightRunner()
    await Promise.all([runner.tick(), runner.tick(), runner.tick()])
    expect(agents()).toHaveLength(1)
    await advance(60_000)
    await advance(60_000)
    expect(agents()).toHaveLength(1)
  })

  it('never calls the lab script for a project that is not the lab', async () => {
    addProject('App', REPO)
    writeRegistry(REPO, ['N-01'])
    await start()
    await advance(60_000)
    expect(agents()).toHaveLength(1)
    expect(labNight).not.toHaveBeenCalled()
  })
})

// The lab night in coordinator mode (agent-workflow-lab#1087): the Alethe turns the flag on, takes
// the coordinator lock and opens one Claude Code tab that coordinates the night.
describe('night runner in the lab', () => {
  type Lab = NonNullable<NightRun['lab']>
  const LAB = 'C:\\lab'
  const QUEM = 'alethe:2026-10-03'
  const TOMAR = `coordenador tomar ${QUEM}`
  const OTHER_HOLDS = {
    code: 1,
    stdout: 'Recusado: a noite já tem coordenador: sessao:x desde 23:00',
  }
  const NO_ID = { code: 2, stdout: 'Recusado: sem identidade de coordenador' }

  function addLab(settings: Partial<NightSettings> = {}) {
    fs.files.set(`${LAB}\\bin\\campanhas.py`, '')
    writeRegistry(LAB, ['N-01'])
    return addProject('Lab', LAB, settings)
  }
  const lab = () => useTodosStore.getState().nightRun.lab
  const coordinators = () =>
    useProjectsStore
      .getState()
      .projects.flatMap((project) =>
        project.terminals.flatMap((terminal) => terminal.tabs.filter((tab) => tab.env)),
      )
  const key = () => {
    const [tab] = coordinators()
    return tab.ptyId ?? tab.id
  }
  /** The tab's process comes up, as the terminal registers it, or ends. */
  const spawn = () => {
    useTerminalsStore.getState().registerPty(key())
    return runner!.idle()
  }
  const exit = () => {
    useTerminalsStore.getState().markExited(key())
    return runner!.idle()
  }
  /** The script calls past the flag reads every check of a running tab makes. */
  const acts = () => script.calls.filter((call) => call !== 'noite-flag estado')
  const typed = () => vi.mocked(writePty).mock.calls.map(([, data]) => data)
  const closes = () => typed().filter((data) => data.includes('a noite vence às'))
  const labDiary = (entradas: object[]) =>
    fs.files.set(diaryOf(LAB), JSON.stringify({ data: '2026-10-03', entradas }))
  const entry = (tarefa: string, resultado: string, rodada?: number) => ({
    tarefa,
    resultado,
    resumo: '',
    evidencia: '',
    hora: '23:50',
    ...(rodada ? { rodada } : {}),
  })

  it('turns the night on, takes the coordinator lock and opens one coordinator tab', async () => {
    const projectId = addLab()
    await start()
    expect(script.calls).toEqual(['noite-flag estado', 'listar --noite', 'noite-flag ligar', TOMAR])
    expect(coordinators()).toHaveLength(1)
    const [tab] = coordinators()
    expect(tab).toMatchObject({
      type: 'claude',
      cwd: LAB,
      extraArgs: ['--permission-mode', 'auto'],
      env: { CAMPANHAS_COORDENADOR: QUEM, CAMPANHAS_TETO_TAREFAS: '5' },
    })
    expect(tab.campaignId).toBeUndefined()
    expect(tab.initialInput).toContain(
      'executar as tarefas livres de campanhas.py listar --noite seguindo references/noite.md: N-01',
    )
    expect(tab.initialInput).toContain(
      'no máximo 5 tarefas nesta noite, rodada de no máximo 2; cada tarefa até 90 min',
    )
    expect(lab()).toMatchObject({
      projectId,
      night: '2026-10-03',
      quem: QUEM,
      fase: 'abrindo',
      ligou: true,
      tentativas: 0,
      tabId: tab.id,
      abertaEm: at('23:30').getTime(),
    })
    expect(current()).toBeNull()
    expect(agents()).toHaveLength(0)
  })

  it('reads a high priority free task (`ID ↑`), never one with its scope held', async () => {
    script.queue['listar --noite'] = [
      {
        code: 0,
        stdout: [
          'Para a noite:',
          '  LEVE-27 ↑     pronta      livre  Título',
          '  NOITE-1234 ↑ pronta      livre  Outro',
          '  N-02          pronta      escopo preso  livre de risco',
          '  N-03          em execução tomada  livre',
        ].join('\n'),
      },
    ]
    addLab()
    await start()
    const [tab] = coordinators()
    expect(tab.initialInput).toContain('references/noite.md: LEVE-27, NOITE-1234.')
  })

  it('passes a task maximum of 1 to the tab and its prompt', async () => {
    addLab({ maxTasks: 1, maxMinutesPerTask: 30 })
    await start()
    const [tab] = coordinators()
    expect(tab.env?.CAMPANHAS_TETO_TAREFAS).toBe('1')
    expect(tab.initialInput).toContain(
      'no máximo 1 tarefas nesta noite, rodada de no máximo 1; cada tarefa até 30 min',
    )
  })

  it('does nothing while a night it did not start is on', async () => {
    script.flag = true
    addLab()
    await start()
    await advance(60_000)
    expect(script.calls).toEqual(['noite-flag estado', 'noite-flag estado'])
    expect(coordinators()).toHaveLength(0)
    expect(lab()).toBeFalsy()
  })

  it('never turns the night on without a candidate, and starts from the proposals', async () => {
    script.livre = []
    const projectId = addLab()
    await start()
    expect(script.calls).toEqual(['noite-flag estado', 'listar --noite', 'selecionar --dry-run'])
    expect(coordinators()).toHaveLength(0)
    expect(nightOf(projectId)?.stopped).toBe('none')

    script.cand = ['N-09']
    useTodosStore.getState().setNightSettings(projectId, nightOn({ maxTasks: 6 }))
    await runner!.idle()
    expect(script.calls).toContain('noite-flag ligar')
    expect(coordinators()[0].initialInput).toContain('Candidatas do selecionar --dry-run: N-09')
  })

  it('never turns the night on with the quota over the threshold', async () => {
    fs.usage = USAGE_FALLBACK_THRESHOLD
    const projectId = addLab()
    await start()
    expect(script.calls).not.toContain('noite-flag ligar')
    expect(nightOf(projectId)?.stopped).toBe('quota')
  })

  it('stops without cleaning up when another session coordinates the night', async () => {
    script.queue['coordenador tomar'] = [OTHER_HOLDS]
    addLab()
    await start()
    await advance(60_000)
    expect(lab()?.fase).toBe('fim')
    expect(script.calls).toEqual(['noite-flag estado', 'listar --noite', 'noite-flag ligar', TOMAR])
    expect(script.flag).toBe(true)
    expect(coordinators()).toHaveLength(0)
  })

  it('after three refused takes turns the night off with the lock, never by soltar', async () => {
    script.queue['coordenador tomar'] = [NO_ID, NO_ID, NO_ID]
    const projectId = addLab()
    await start()
    expect(lab()).toMatchObject({ fase: 'tomando', tentativas: 1 })
    await advance(60_000)
    expect(lab()?.tentativas).toBe(2)
    await advance(60_000)
    expect(script.calls).toEqual([
      'noite-flag estado',
      'listar --noite',
      'noite-flag ligar',
      TOMAR,
      TOMAR,
      TOMAR,
      TOMAR,
      'noite-flag desligar',
    ])
    expect(script.flag).toBe(false)
    expect(lab()?.fase).toBe('fim')
    expect(nightOf(projectId)?.stopped).toBe('failures')
  })

  it('touches nothing in the cleanup when another session holds the lock', async () => {
    script.queue['coordenador tomar'] = [NO_ID, NO_ID, NO_ID, OTHER_HOLDS]
    addLab()
    await start()
    await advance(2 * 60_000)
    expect(acts().slice(-1)).toEqual([TOMAR])
    expect(script.flag).toBe(true)
    expect(lab()?.fase).toBe('fim')
  })

  it('cleans up after the tab could not be created three times', async () => {
    const createTerminal = useProjectsStore.getState().createTerminal
    useProjectsStore.setState({
      createTerminal: () => {
        throw new Error('no room')
      },
    })
    try {
      addLab()
      await start()
      expect(lab()).toMatchObject({ fase: 'abrindo', tentativas: 1 })
      await advance(2 * 60_000)
      expect(acts().slice(-2)).toEqual([TOMAR, 'noite-flag desligar'])
      expect(lab()?.fase).toBe('fim')
    } finally {
      useProjectsStore.setState({ createTerminal })
    }
  })

  it('keeps the lock from another session between its take and the desligar', async () => {
    addLab()
    await start()
    await spawn()
    const intruder: unknown[] = []
    script.before = (acao) => {
      if (acao === 'noite-flag desligar') intruder.push(script.tomar('sessao:x'))
    }
    vi.setSystemTime(at('06:00', 4))
    await advance(60_000)
    expect(intruder).toEqual([
      { code: 1, stdout: `Recusado: a noite já tem coordenador: ${QUEM} desde 23:00` },
    ])
    expect(acts().slice(-2)).toEqual([TOMAR, 'noite-flag desligar'])
    expect(acts().some((call) => call.includes('soltar'))).toBe(false)
    expect(script.flag).toBe(false)
    expect(coordinators()).toHaveLength(0)
  })

  // The tab opened again reads the free tasks again: some may be taken by now.
  const phases: [Lab['fase'], boolean, string[]][] = [
    ['ligando', false, ['noite-flag estado', 'noite-flag ligar', TOMAR, 'listar --noite']],
    ['ligando', true, ['noite-flag estado', TOMAR, 'listar --noite']],
    ['tomando', true, [TOMAR, 'listar --noite']],
    ['abrindo', true, ['noite-flag estado', TOMAR, 'listar --noite']],
  ]
  it.each(phases)(
    'after a restart in %s (flag on: %s) goes on from there',
    async (fase, flag, calls) => {
      script.flag = flag
      const projectId = addLab()
      const saved: Lab = {
        projectId,
        night: '2026-10-03',
        quem: QUEM,
        fase,
        ligou: true,
        tentativas: 0,
        terminalId: null,
        tabId: null,
      }
      void useTodosStore.getState().setNightRun({ current: null, nights: {}, lab: saved })
      await start()
      expect(script.calls).toEqual(calls)
      expect(coordinators()).toHaveLength(1)
      expect(lab()?.fase).toBe('abrindo')
    },
  )

  it('after a restart with its tab open, follows that tab', async () => {
    script.flag = true
    const projectId = addLab()
    const terminal = useProjectsStore.getState().createTerminal(projectId, {
      name: 'noite',
      cwd: LAB,
      firstTab: { type: 'claude', cwd: LAB, env: { CAMPANHAS_COORDENADOR: QUEM } },
    })
    void useTodosStore.getState().setNightRun({
      current: null,
      nights: {},
      lab: {
        projectId,
        night: '2026-10-03',
        quem: QUEM,
        fase: 'abrindo',
        ligou: true,
        tentativas: 0,
        terminalId: terminal.id,
        tabId: terminal.tabs[0].id,
        abertaEm: at('23:30').getTime(),
      },
    })
    await start()
    expect(coordinators()).toHaveLength(1)
    await spawn()
    expect(lab()?.fase).toBe('aba')
  })

  it('waits 2 min for the process; without one it closes the tab and opens another', async () => {
    addLab()
    await start()
    const [first] = coordinators()
    await advance(60_000)
    expect(coordinators()).toEqual([first])
    expect(lab()?.tentativas).toBe(0)
    await advance(60_000)
    expect(coordinators()).toHaveLength(0)
    expect(lab()).toMatchObject({ fase: 'abrindo', tentativas: 1, tabId: null })
    await advance(60_000)
    expect(coordinators()).toHaveLength(1)
    expect(coordinators()[0].id).not.toBe(first.id)
  })

  it('counts an exit in the first 2 min as a failed launch', async () => {
    addLab()
    await start()
    await spawn()
    expect(lab()).toMatchObject({ fase: 'aba', iniciadaEm: at('23:30').getTime() })
    await advance(60_000)
    await exit()
    expect(lab()).toMatchObject({ fase: 'abrindo', tentativas: 1 })
    expect(coordinators()).toHaveLength(0)
    expect(acts()).not.toContain('noite-flag desligar')
  })

  it('turns the night off with the lock at the third failed launch', async () => {
    const projectId = addLab()
    await start()
    await advance(8 * 60_000)
    expect(lab()?.fase).toBe('fim')
    expect(acts().slice(-2)).toEqual([TOMAR, 'noite-flag desligar'])
    expect(script.flag).toBe(false)
    expect(nightOf(projectId)?.stopped).toBe('failures')
    expect(coordinators()).toHaveLength(0)
  })

  it('ends the night with the lock when the tab exits after 2 min, never by soltar', async () => {
    const projectId = addLab()
    await start()
    await spawn()
    await advance(3 * 60_000)
    script.calls = []
    await exit()
    expect(script.calls).toEqual(['noite-flag estado', TOMAR, 'noite-flag desligar'])
    expect(script.flag).toBe(false)
    expect(lab()?.fase).toBe('fim')
    expect(nightOf(projectId)?.stopped).toBe('none')
    await advance(60_000)
    expect(script.calls).toHaveLength(3)
    expect(coordinators()).toHaveLength(1)
  })

  it('touches nothing at the end when another session holds the lock', async () => {
    addLab()
    await start()
    await spawn()
    await advance(3 * 60_000)
    script.holder = 'sessao:x'
    await exit()
    expect(acts().slice(-1)).toEqual([TOMAR])
    expect(script.flag).toBe(true)
    expect(lab()?.fase).toBe('fim')
  })

  it('only ends when the flag is already off', async () => {
    addLab()
    await start()
    await spawn()
    script.flag = false
    script.calls = []
    await advance(60_000)
    expect(script.calls).toEqual(['noite-flag estado'])
    expect(lab()?.fase).toBe('fim')
  })

  it('orders a pause once when the quota passes the threshold, none when unread', async () => {
    addLab()
    await start()
    await spawn()
    fs.usageFails = true
    await advance(60_000)
    expect(typed()).toEqual([])
    fs.usageFails = false
    fs.usage = USAGE_FALLBACK_THRESHOLD
    await advance(60_000)
    expect(vi.mocked(writePty).mock.calls).toEqual([
      [key(), expect.stringMatching(/\(cota\);.*\r$/)],
    ])
    await advance(60_000)
    expect(typed()).toHaveLength(1)
  })

  it('orders a pause when no task fits before the end, once with the quota too', async () => {
    addLab()
    await start()
    await spawn()
    vi.setSystemTime(at('04:31', 4))
    fs.usage = USAGE_FALLBACK_THRESHOLD
    await advance(60_000)
    await advance(60_000)
    expect(typed()).toEqual([expect.stringContaining('(sem tempo para uma tarefa até 06:00)')])
  })

  it('orders the close 15 min before the end once, then closes the tab and turns the night off', async () => {
    addLab()
    await start()
    await spawn()
    vi.setSystemTime(at('05:43', 4))
    await advance(60_000)
    expect(closes()).toEqual([])
    await advance(60_000)
    expect(closes()).toEqual([expect.stringContaining('a noite vence às 06:00')])
    await advance(60_000)
    expect(closes()).toHaveLength(1)
    vi.setSystemTime(at('06:00', 4))
    await advance(60_000)
    expect(coordinators()).toHaveLength(0)
    expect(acts().slice(-2)).toEqual([TOMAR, 'noite-flag desligar'])
    expect(lab()?.fase).toBe('fim')
  })

  it('orders the close when the diary holds the task maximum', async () => {
    addLab({ maxTasks: 2 })
    await start()
    await spawn()
    labDiary([entry('N-01', 'ok', 1), entry('N-02', 'aguarda-voce', 1)])
    await advance(60_000)
    expect(closes()).toHaveLength(1)
  })

  it('counts tasks for the maximum as the lab does: a reap stub ends no task', async () => {
    addLab({ maxTasks: 2 })
    await start()
    await spawn()
    const stub = (tarefa: string, rodada: number) => ({
      ...entry(tarefa, 'parou', rodada),
      reap: true,
    })
    const diary = [stub('N-01', 1), entry('N-01', 'ok', 2), stub('N-02', 2)]
    labDiary(diary)
    await advance(60_000)
    expect(closes()).toEqual([])
    labDiary([...diary, entry('N-02', 'ok', 3)])
    await advance(60_000)
    expect(closes()).toHaveLength(1)
  })

  it('counts the lab’s nao-confirmado as a failure', async () => {
    addLab()
    await start()
    await spawn()
    labDiary([entry('N-01', 'falhou', 1), entry('N-02', 'nao-confirmado', 2)])
    await advance(60_000)
    expect(closes()).toHaveLength(1)
  })

  it('orders the close after two failed results in a row, counting only rounds', async () => {
    addLab()
    await start()
    await spawn()
    labDiary([entry('N-01', 'falhou'), entry('N-02', 'parou')])
    await advance(60_000)
    expect(closes()).toEqual([])
    labDiary([entry('N-01', 'falhou', 1), entry('N-02', 'parou', 2)])
    await advance(60_000)
    expect(closes()).toHaveLength(1)
  })

  it('orders the close naming a take past its minutes', async () => {
    addLab({ maxMinutesPerTask: 30 })
    await start()
    await spawn()
    const tomadas = `${LAB}\\.workflow\\local\\tomadas`
    const quando = at('23:30').toISOString()
    fs.files.set(
      `${tomadas}\\N-01.json`,
      JSON.stringify({ tarefa: 'N-01', quando, escopo_sha256: 'abc' }),
    )
    fs.files.set(`${tomadas}\\coordenador.json`, JSON.stringify({ quem: QUEM, quando }))
    await advance(60_000)
    expect(closes()).toEqual([])
    vi.setSystemTime(at('00:01', 4))
    await advance(60_000)
    expect(closes()).toEqual([expect.stringContaining('já para: N-01.')])
  })

  it('never counts a take the lab no longer holds: 12 h old, another task or no scope hash', async () => {
    addLab({ maxMinutesPerTask: 30 })
    await start()
    await spawn()
    const tomadas = `${LAB}\\.workflow\\local\\tomadas`
    const take = (file: string, row: object) =>
      fs.files.set(`${tomadas}\\${file}.json`, JSON.stringify(row))
    const late = at('23:00').toISOString()
    // A stale claim the lab never deletes, as AUDITORIA-24 from a night before.
    take('A-24', { tarefa: 'A-24', quando: at('11:00').toISOString(), escopo_sha256: 'abc' })
    take('N-02', { tarefa: 'N-03', quando: late, escopo_sha256: 'abc' })
    take('N-04', { tarefa: 'N-04', quando: late })
    await advance(60_000)
    expect(closes()).toEqual([])
  })

  // Codex review r1 of #211.
  /** A lab night saved before a restart, with its coordinator tab when `withTab`. */
  function restored(fase: Lab['fase'], extra: Partial<Lab> = {}, withTab = false) {
    const projectId = addLab()
    const terminal = withTab
      ? useProjectsStore.getState().createTerminal(projectId, {
          name: 'noite',
          cwd: LAB,
          firstTab: { type: 'claude', cwd: LAB, env: { CAMPANHAS_COORDENADOR: QUEM } },
        })
      : null
    void useTodosStore.getState().setNightRun({
      current: null,
      nights: {},
      lab: {
        projectId,
        night: '2026-10-03',
        quem: QUEM,
        fase,
        ligou: true,
        tentativas: 0,
        terminalId: terminal?.id ?? null,
        tabId: terminal?.tabs[0].id ?? null,
        ...extra,
      },
    })
    return projectId
  }

  it('never opens the tab again once the night is off', async () => {
    restored('abrindo')
    await start()
    expect(script.calls).toEqual(['noite-flag estado'])
    expect(coordinators()).toHaveLength(0)
    expect(lab()?.fase).toBe('fim')
  })

  it('never opens the tab again while another session holds the lock', async () => {
    script.flag = true
    script.holder = 'sessao:x'
    restored('abrindo')
    await start()
    expect(script.calls).toEqual(['noite-flag estado', TOMAR])
    expect(coordinators()).toHaveLength(0)
    expect(lab()?.fase).toBe('fim')
    expect(script.flag).toBe(true)
  })

  it('gives a restored tab 2 min from the restart to come back', async () => {
    script.flag = true
    script.holder = QUEM
    const started = { abertaEm: at('22:00').getTime(), iniciadaEm: at('22:01').getTime() }
    restored('aba', started, true)
    await start()
    await advance(60_000)
    expect(lab()?.fase).toBe('aba')
    await spawn()
    await advance(3 * 60_000)
    expect(lab()?.fase).toBe('aba')
    expect(acts()).not.toContain('noite-flag desligar')
    expect(script.flag).toBe(true)
  })

  it('reads a restored tab that never comes back as a failed launch', async () => {
    script.flag = true
    script.holder = QUEM
    const started = { abertaEm: at('22:00').getTime(), iniciadaEm: at('22:01').getTime() }
    restored('aba', started, true)
    await start()
    await advance(2 * 60_000)
    expect(lab()).toMatchObject({ fase: 'abrindo', tentativas: 1 })
    expect(script.flag).toBe(true)
  })

  it('waits 2 min from the restart for a tab that was still opening', async () => {
    script.flag = true
    script.holder = QUEM
    restored('abrindo', { abertaEm: at('23:20').getTime() }, true)
    await start()
    await advance(60_000)
    expect(lab()).toMatchObject({ fase: 'abrindo', tentativas: 0 })
    expect(coordinators()).toHaveLength(1)
    await advance(60_000)
    expect(lab()).toMatchObject({ fase: 'abrindo', tentativas: 1 })
  })

  it('keeps following a night whose window crosses noon', async () => {
    vi.setSystemTime(at('11:30'))
    addLab({ start: '11:00', end: '13:00', maxMinutesPerTask: 30 })
    await start()
    await spawn()
    expect(lab()?.quem).toBe('alethe:2026-10-02')
    vi.setSystemTime(at('12:45'))
    await advance(60_000)
    expect(closes()).toEqual([expect.stringContaining('a noite vence às 13:00')])
    vi.setSystemTime(at('13:00'))
    await advance(60_000)
    expect(acts().slice(-2)).toEqual(['coordenador tomar alethe:2026-10-02', 'noite-flag desligar'])
    expect(lab()?.fase).toBe('fim')
  })

  it('keeps the cleanup pending when desligar fails, and retries it with the lock', async () => {
    addLab()
    await start()
    expect(lab()?.ligadaEm).toBe(at('23:30').getTime())
    await spawn()
    script.queue['noite-flag desligar'] = [{ code: 1, stdout: 'noite não desligou: lock' }]
    vi.setSystemTime(at('06:00', 4))
    await advance(60_000)
    expect(lab()?.fase).not.toBe('fim')
    expect(script.flag).toBe(true)
    await advance(60_000)
    expect(acts().slice(-4)).toEqual([TOMAR, 'noite-flag desligar', TOMAR, 'noite-flag desligar'])
    expect(script.flag).toBe(false)
    expect(lab()?.fase).toBe('fim')
  })

  it('drops a lab night turned on more than 12 h ago, touching nothing', async () => {
    script.flag = true
    restored('aba', { ligadaEm: at('23:30').getTime() - 13 * 3_600_000 }, true)
    await start()
    expect(script.calls).toEqual([])
    expect(lab()?.fase).toBe('fim')
  })

  // Codex review r2 of #211: an order is marked sent only once typed and saved.
  it('types an order again at the next check when the terminal refused it', async () => {
    addLab()
    await start()
    await spawn()
    fs.usage = USAGE_FALLBACK_THRESHOLD
    vi.mocked(writePty).mockRejectedValueOnce(new Error('pty gone'))
    await advance(60_000)
    expect(typed()).toHaveLength(1)
    expect(lab()?.pausaEm).toBeUndefined()
    await advance(60_000)
    expect(typed()).toHaveLength(2)
    expect(lab()?.pausaEm).toBe(at('23:32').getTime())
    await advance(60_000)
    expect(typed()).toHaveLength(2)
  })

  it('types an order again at the next check when its mark could not be saved', async () => {
    let fail = false
    const storage = {
      read: async () => ({}),
      set: vi.fn((key: string) =>
        fail && key === 'nightRun' ? Promise.reject(new Error('disk full')) : Promise.resolve(),
      ),
    } as unknown as PluginStorage
    await hydrateTodos(storage, { todos: [], storagePath: '' })
    addLab()
    await start()
    await spawn()
    fs.usage = USAGE_FALLBACK_THRESHOLD
    fail = true
    await advance(60_000)
    expect(typed()).toHaveLength(1)
    expect(lab()?.pausaEm).toBeUndefined()
    fail = false
    await advance(60_000)
    expect(typed()).toHaveLength(2)
    expect(lab()?.pausaEm).toBe(at('23:32').getTime())
    await advance(60_000)
    expect(typed()).toHaveLength(2)
  })
})
