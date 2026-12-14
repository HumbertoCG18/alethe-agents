/**
 * The night scheduler (Modo noite). Inside a project's window it runs that project's free night
 * tasks one at a time, at most one across the app, each in a fresh Claude Code tab opened as Open
 * does, until a stop condition. It is started once when the Todo plugin activates, so it does not
 * depend on the Todo tab being open, and keeps its state in the plugin's storage so a restart
 * never starts a task twice.
 *
 * The lab is the exception (agent-workflow-lab#1087): its night is turned on by the Alethe, which
 * takes the night's coordinator lock and opens one Claude Code tab that coordinates the whole night
 * by the lab's noite.md, with the Alethe's limits.
 */
import { claudeFitness } from '../../lib/agentFitness'
import {
  type Campaign,
  type CampaignTask,
  labNightClose,
  labNightPause,
  labNightPrompt,
  type NightEntry,
  type NightResult,
  parseCampaigns,
  parseNightDiary,
  registryPath,
  workflowPath,
} from '../../lib/campaigns'
import { getCachedClaudeUsage } from '../../lib/claudeUsageCache'
import {
  appendNightEntry,
  inWindow,
  nextNightTask,
  nightDate,
  type NightSettings,
  shouldStop,
  type StopInput,
  type StopReason,
  taskDone,
  windowEnd,
} from '../../lib/nightScheduler'
import {
  campaignRegistryWrite,
  labNight,
  type LabNightAction,
  type LabNightOutput,
  listDirectory,
  listenFileChanged,
  readTextFile,
  worktreeCheckouts,
  writePty,
} from '../../lib/tauri'
import { getProjectDefaultCwd } from '../../lib/terminalFactory'
import { useProjectsStore } from '../../stores/projectsStore'
import { useTerminalsStore } from '../../stores/terminalsStore'
import { useUiStore } from '../../stores/uiStore'
import { openCampaign, type Registry } from './campaignView'
import { type LabNight, type NightRun, useTodosStore } from './store'
import { createWatchSet } from './watchSet'

const TICK_MS = 60_000
/** Pause between the end of a task and the start of the next. */
const REST_MS = 30_000
/** A coordinator tab whose process is not up this long after it was opened failed to launch. */
// shortcut: ABRIR_MS also counts the memory wait and the spawn slot (useXtermSession), which the store does not expose; a slow spawn becomes a failed launch and the third one turns the night off (the safe side); read the tab's bootPhase if that happens.
const ABRIR_MS = 2 * 60_000
/** A coordinator process that ends this soon after it came up failed to launch. */
const INICIO_MS = 2 * 60_000
/** The closing order goes to the coordinator this long before the window ends. */
const ORDEM_MS = 15 * 60_000
/** Failed launches of the lab night that end it. */
const MAX_TENTATIVAS = 3
/** The lab flag's life from its `ligar` (campanhas.py noite_ate). */
const NOITE_MS = 12 * 3_600_000

type Running = NonNullable<NightRun['current']>
type Night = NightRun['nights'][string]

const todos = () => useTodosStore.getState()

/**
 * Saves the run state in the background. Only the start must be saved before going on; a later
 * save that fails leaves an older state, which a restart reads as the task still running.
 */
const save = (run: NightRun) =>
  todos()
    .setNightRun(run)
    .catch(() => {})

const noitesFolder = (main: string) => workflowPath(main, 'local', 'noites')
const diaryPath = (main: string, night: string) =>
  workflowPath(main, 'local', 'noites', `${night}.json`)

/** The diaries a task's line may land in: the night it started, and tonight (after noon). */
const diaryPaths = (main: string, startedAt: number) =>
  [...new Set([nightDate(new Date(startedAt)), nightDate(new Date())])].map((night) =>
    diaryPath(main, night),
  )

const clock = (date: Date) =>
  [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':')

async function checkoutsOf(projectId: string) {
  const { projects } = useProjectsStore.getState()
  const project = projects.find((item) => item.id === projectId)
  const path = project ? getProjectDefaultCwd(project, projects) : ''
  const checkouts = path ? await worktreeCheckouts(path).catch(() => null) : null
  return checkouts?.main ? { main: checkouts.main, checkouts } : null
}

/** The project's registry, read as the Todo tab reads it; null without a valid one. */
async function loadRegistry(projectId: string): Promise<Registry | null> {
  const found = await checkoutsOf(projectId)
  if (!found) return null
  const path = registryPath(found.main)
  const text = await readTextFile(path).catch(() => null)
  const parsed = text === null ? null : parseCampaigns(text)
  if (!parsed || text === null || parsed.errors.length > 0) return null
  return { ...parsed, projectId, path, main: found.main, checkouts: found.checkouts, text }
}

const readDiary = (path: string) => readTextFile(path).then(parseNightDiary, () => null)

type StopOutcome = { kind: 'written' } | { kind: 'done'; entry: NightEntry } | { kind: 'failed' }

/**
 * Appends `parou` for the task to the diary `campanhas.py noite` would write to now, under its
 * lock. A line the agent wrote meanwhile, seen when the write meets a conflict, wins instead.
 */
async function recordStopped(main: string, task: Running, summary: string): Promise<StopOutcome> {
  const now = new Date()
  const night = nightDate(now)
  const path = diaryPath(main, night)
  const entry = {
    task: task.taskId,
    result: 'parou' as const,
    summary,
    evidence: '',
    time: clock(now),
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const text = await readTextFile(path).catch(() => null)
    const done = taskDone(text === null ? null : parseNightDiary(text), task.taskId, task.startedAt)
    if (done) return { kind: 'done', entry: done }
    const content = appendNightEntry(text, night, entry)
    if (content === null) return { kind: 'failed' }
    try {
      await campaignRegistryWrite(path, text ?? '', content)
      return { kind: 'written' }
    } catch (error) {
      if (error !== 'conflict') return { kind: 'failed' }
    }
  }
  return { kind: 'failed' }
}

/** Claude's usage from the shared cache; null when it cannot be read. */
const claudeUsage = () => getCachedClaudeUsage().then(claudeFitness, () => null)

function saveNight(projectId: string, night: Night) {
  const { nightRun } = todos()
  void save({ ...nightRun, nights: { ...nightRun.nights, [projectId]: night } })
}

const under = (main: string, ...parts: string[]) =>
  [main.replace(/[\\/]+$/, ''), ...parts].join(main.includes('\\') ? '\\' : '/')

/**
 * The project's night runs as the lab's coordinator: its main checkout holds the lab script. Only
 * the lab for now; other projects keep one tab per task until the lab runs nights per project.
 */
const modoCoordenador = (main: string) =>
  listDirectory(under(main, 'bin')).then(
    (entries) => entries.some((entry) => !entry.is_dir && entry.name === 'campanhas.py'),
    () => false,
  )

/** The lab script's answer, run in the main checkout; null when it could not run or timed out. */
const script = (main: string, acao: LabNightAction, quem?: string) =>
  labNight(main, main, acao, quem).catch(() => null)

type Candidates = { ids: string[]; cand: string[] }

/**
 * Free tasks of `listar --noite`, else the ids `selecionar --dry-run` would open, read as the
 * /noite mod reads them; null when a call failed or its cota note is unreadable.
 */
async function candidates(main: string): Promise<Candidates | null> {
  const listed: LabNightOutput | null = await script(main, 'listar --noite')
  if (listed?.code !== 0) return null
  const lines = listed.stdout.split('\n')
  const head = lines.findIndex((line) => line.startsWith('Para a noite:'))
  const ids = (head < 0 ? [] : lines.slice(head + 1)).flatMap(
    // `ID ↑` marks a high priority task; the state can be two words (`em execução`).
    (line) => /^\s+(\S+)(?: ↑)?\s+\S+(?: \S+)?\s+livre(?=\s|$)/.exec(line)?.[1] ?? [],
  )
  if (ids.length) return { ids, cand: [] }
  const dry = await script(main, 'selecionar --dry-run')
  if (dry?.code !== 0 || dry.stdout.includes('`pendentes` ilegível')) return null
  const cand = dry.stdout
    .split('\n')
    .flatMap((line) => /^(\S+) dry-run: abriria /.exec(line)?.[1] ?? [])
  return { ids, cand }
}

/** The lab night's tab, while it is still open. */
const labTab = (lab: LabNight) =>
  useProjectsStore
    .getState()
    .projects.find((project) => project.id === lab.projectId)
    ?.terminals.find((terminal) => terminal.id === lab.terminalId)
    ?.tabs.find((tab) => tab.id === lab.tabId) ?? null

/** The tab's process as the terminal registered it (the TerminalPane key); none before a spawn. */
const labPty = (lab: LabNight) => {
  const tab = labTab(lab)
  const key = tab ? (tab.ptyId ?? tab.id) : null
  return { tab, key, entry: key ? useTerminalsStore.getState().byPtyId[key] : undefined }
}

/**
 * Takes already held past the minutes per task (`.workflow/local/tomadas/<ID>.json`). Only a take
 * the lab's `tomada()` still holds counts: its own task, a scope hash, and under 12 h old.
 */
async function overdueTakes(main: string, now: number, minutes: number): Promise<string[]> {
  const files = await listDirectory(workflowPath(main, 'local', 'tomadas')).catch(() => [])
  const overdue: string[] = []
  for (const file of files) {
    if (file.is_dir || !file.name.endsWith('.json')) continue
    const take = await readTextFile(file.path)
      .then(
        (text) =>
          JSON.parse(text) as { tarefa?: unknown; quando?: unknown; escopo_sha256?: unknown },
      )
      .catch(() => null)
    const since = typeof take?.quando === 'string' ? Date.parse(take.quando) : NaN
    if (
      typeof take?.tarefa === 'string' &&
      `${take.tarefa}.json` === file.name &&
      typeof take.escopo_sha256 === 'string' &&
      since > now - NOITE_MS &&
      since <= now - minutes * 60_000
    ) {
      overdue.push(take.tarefa)
    }
  }
  return overdue
}

/**
 * Starts the scheduler: a check every minute, when a project's settings change and when tonight's
 * diary changes, plus one 30 s after each task ends. `tick` runs a check now and resolves when it
 * (and any check asked for meanwhile) is over; `idle` waits for the check in progress, if any.
 * Checks never overlap.
 */
export function startNightRunner(): {
  tick: () => Promise<void>
  idle: () => Promise<void>
  stop: () => void
} {
  let stopped = false
  let pending: Promise<void> | null = null
  let again = false
  let restUntil = 0
  let restTimer: ReturnType<typeof setTimeout> | undefined
  // A task already running at the first check was started before a restart.
  let firstCheck = true
  const watches = createWatchSet()

  const tick = (): Promise<void> => {
    if (stopped) return Promise.resolve()
    if (pending) {
      again = true
      return pending
    }
    pending = (async () => {
      try {
        do {
          again = false
          await step()
        } while (again && !stopped)
      } catch (error) {
        console.warn('[night scheduler] check failed:', error)
      } finally {
        pending = null
      }
    })()
    return pending
  }

  const step = async () => {
    const afterRestart = firstCheck
    firstCheck = false
    const { current, lab } = todos().nightRun
    // Whatever the date: a window across noon changes `nightDate` while the night goes on.
    if (lab && lab.fase !== 'fim') await checkLab(lab, afterRestart)
    else if (current) await checkRunning(current, afterRestart)
    else if (Date.now() >= restUntil) await startNext()
  }

  const watchDiaries = (main: string, startedAt: number) => {
    const paths = diaryPaths(main, startedAt)
    for (const path of [noitesFolder(main), ...paths]) watches.watch(path)
    return paths
  }

  /** Closes the night's own tab and its process; the terminal goes only when that was all of it. */
  const closeTab = (current: Pick<Running, 'projectId' | 'terminalId' | 'tabId'>) => {
    const projects = useProjectsStore.getState()
    const terminal = projects.projects
      .find((project) => project.id === current.projectId)
      ?.terminals.find((item) => item.id === current.terminalId)
    if (!terminal || !current.tabId || !terminal.tabs.some((tab) => tab.id === current.tabId)) {
      return
    }
    if (terminal.tabs.length === 1) projects.deleteTerminal(current.projectId, terminal.id)
    else projects.closeSubTab(current.projectId, terminal.id, current.tabId)
  }

  /** Closes the task's tab, counts its result and rests before the next one. */
  const finish = (current: Running, result: NightResult, stop: StopReason | null = null) => {
    closeTab(current)
    watches.clear()
    const { nightRun } = todos()
    const night = nightRun.nights[current.projectId]
    const failed = result === 'falhou' || result === 'parou'
    void save({
      current: null,
      nights: night
        ? {
            ...nightRun.nights,
            [current.projectId]: {
              ...night,
              failures: failed ? night.failures + 1 : 0,
              stopped: stop ?? night.stopped,
            },
          }
        : nightRun.nights,
    })
    restUntil = Date.now() + REST_MS
    clearTimeout(restTimer)
    restTimer = setTimeout(() => void tick(), REST_MS)
  }

  /**
   * Done when the diary has its line. At the deadline set when it started, or when found after a
   * restart, it is recorded as `parou`; when that line cannot be written it is tried once more at
   * the next check, and then the night ends rather than lose it.
   */
  const checkRunning = async (current: Running, afterRestart: boolean) => {
    const over = afterRestart || current.pendingStop !== undefined || Date.now() >= current.deadline
    const found = await checkoutsOf(current.projectId)
    if (!found) {
      // The project is gone or no longer a repository: there is no diary to read or write.
      if (over) finish(current, 'parou')
      return
    }
    for (const path of watchDiaries(found.main, current.startedAt)) {
      const entry = taskDone(await readDiary(path), current.taskId, current.startedAt)
      if (entry) {
        finish(current, entry.result)
        return
      }
    }
    if (!over) return
    const minutes = Math.round((current.deadline - current.startedAt) / 60_000)
    const summary =
      current.pendingStop ??
      (afterRestart ? 'Alethe reiniciado' : `tempo esgotado no agendador (${minutes} min)`)
    const outcome = await recordStopped(found.main, current, summary)
    if (outcome.kind === 'done') finish(current, outcome.entry.result)
    else if (outcome.kind === 'written') finish(current, 'parou')
    else if (current.pendingStop === undefined) {
      void save({ ...todos().nightRun, current: { ...current, pendingStop: summary } })
    } else finish(current, 'parou', 'diary')
  }

  /**
   * Starts `task` unless the settings or the clock changed during the reads that chose it. The
   * start, with the task marked attempted tonight, is saved before the tab is opened.
   */
  const begin = async (
    projectId: string,
    registry: Registry,
    pick: { campaign: Campaign; task: CampaignTask },
    counts: Night,
    quotaUnread: boolean,
  ) => {
    const settings = todos().nightSettings[projectId]
    const now = new Date()
    const end = settings ? windowEnd(now, settings.start, settings.end) : null
    if (!settings?.enabled || !end) return
    const input = { now, settings, ...counts, hasTask: true, usage: null }
    if (shouldStop(input)) return
    const startedAt = now.getTime()
    const current: Running = {
      projectId,
      campaignId: pick.campaign.id,
      taskId: pick.task.id,
      terminalId: null,
      tabId: null,
      startedAt,
      deadline: Math.min(startedAt + settings.maxMinutesPerTask * 60_000, end.getTime()),
      ...(quotaUnread ? { quotaUnread } : {}),
    }
    const nights = {
      ...todos().nightRun.nights,
      [projectId]: {
        ...counts,
        started: counts.started + 1,
        attempted: [...counts.attempted, pick.task.id],
      },
    }
    try {
      await todos().setNightRun({ current, nights })
    } catch {
      void save({ current: null, nights })
      return
    }
    const terminalId = await openCampaign(projectId, pick.campaign, 'claude', registry, pick.task)
    const tabId = terminalId
      ? (useProjectsStore
          .getState()
          .projects.find((project) => project.id === projectId)
          ?.terminals.find((terminal) => terminal.id === terminalId)?.activeTabId ?? null)
      : null
    if (!terminalId || !tabId) {
      void save({ ...todos().nightRun, current: null })
      return
    }
    void save({ ...todos().nightRun, current: { ...current, terminalId, tabId } })
    watchDiaries(registry.main, startedAt)
  }

  /** Saves the lab night; false when the save failed, so the call it precedes is not made. */
  const persist = (lab: LabNight) =>
    todos()
      .setNightRun({ ...todos().nightRun, lab })
      .then(
        () => true,
        () => false,
      )

  /** The lab night is over: `fim`, and the project's night ended for `stopped`. */
  const finishLab = (lab: LabNight, stopped: StopReason) => {
    const { nightRun } = todos()
    const saved = nightRun.nights[lab.projectId]
    const night: Night =
      saved?.night === lab.night
        ? saved
        : { night: lab.night, started: 0, failures: 0, stopped: null, attempted: [] }
    void save({
      ...nightRun,
      lab: { ...lab, fase: 'fim' },
      nights: { ...nightRun.nights, [lab.projectId]: { ...night, stopped } },
    })
  }

  /**
   * Ends the night it turned on while holding it: takes the lock back (a free one it takes) and,
   * when it ran `ligar`, turns the flag off, which drops flag and lock together. Never `soltar`:
   * between the two no other session can take the lock. With another coordinator, or no identity,
   * it touches nothing and the flag stays until /dia or its 12 h.
   */
  // shortcut: an owner's /noite that renewed the flag and kept the lock, or a day session made coordinator before the Alethe's first take, is turned off with it (the mod's limit, ACH-0192); upgrade with desligar checking the lock in campanhas.py if both ways come to share nights.
  const release = async (lab: LabNight, main: string, stopped: StopReason) => {
    const took = await script(main, 'coordenador tomar', lab.quem)
    const ours = took?.code === 0
    // Settled without it: another coordinator, the night already off, or no identity.
    const settled =
      took !== null &&
      (took.code === 2 || /a noite já tem coordenador:|noite desligada/.test(took.stdout))
    if (ours && lab.ligou) {
      if ((await script(main, 'noite-flag desligar'))?.code === 0) return finishLab(lab, stopped)
    } else if (ours || settled) return finishLab(lab, stopped)
    // A lock timeout or no answer: the cleanup stays pending and the lock is taken again next time.
    await persist({ ...lab, limpeza: stopped })
  }

  /** One failed try: the phase runs again at the next check, and the third failure cleans up. */
  const failed = async (lab: LabNight, main: string, retry: Partial<LabNight> = {}) => {
    const next = { ...lab, ...retry, tentativas: lab.tentativas + 1 }
    if (next.tentativas >= MAX_TENTATIVAS) await release(next, main, 'failures')
    else await persist(next)
  }

  /** Opens the coordinator tab in the main checkout; it counts as started only once its process is up. */
  const openLab = async (
    lab: LabNight,
    main: string,
    settings: NightSettings,
    found?: Candidates,
  ) => {
    const pick = found ?? (await candidates(main))
    if (!pick) return failed(lab, main)
    const opening = { ...lab, fase: 'abrindo' as const, abertaEm: Date.now() }
    if (!(await persist(opening))) return
    let terminalId: string
    try {
      const terminal = useProjectsStore.getState().createTerminal(lab.projectId, {
        name: lab.quem,
        cwd: main,
        firstTab: {
          type: 'claude',
          cwd: main,
          // Unattended, as the night's task tabs: Claude's auto mode, never bypassing permissions.
          extraArgs: ['--permission-mode', 'auto'],
          initialInput: labNightPrompt(pick.ids, pick.cand, settings),
          // The tab and every session it starts hold the lock; tomar refuses past the task maximum.
          env: {
            CAMPANHAS_COORDENADOR: lab.quem,
            CAMPANHAS_TETO_TAREFAS: String(settings.maxTasks),
          },
        },
      })
      terminalId = terminal.id
      await persist({ ...opening, terminalId, tabId: terminal.activeTabId })
    } catch {
      return failed(opening, main)
    }
    // As the night's task tabs are focused: the pane mounts without leaving the user's view.
    useProjectsStore.getState().focusWorkspaceTerminal(lab.projectId, terminalId)
    const ui = useUiStore.getState()
    ui.setActiveTerminal(lab.projectId, terminalId)
    ui.requestPaneFocus(terminalId)
  }

  /** Runs the lab night from its saved phase on; each phase is saved before its call. */
  const advanceLab = async (
    start: LabNight,
    main: string,
    settings: NightSettings,
    found?: Candidates,
  ) => {
    let lab = start
    while (lab.fase === 'ligando' || lab.fase === 'tomando') {
      if (!(await persist(lab))) return
      if (lab.fase === 'ligando') {
        const out = await script(main, 'noite-flag ligar')
        if (out?.code !== 0 || out.stdout.includes('noite não ligou:')) return failed(lab, main)
        lab = { ...lab, fase: 'tomando' }
      } else {
        const out = await script(main, 'coordenador tomar', lab.quem)
        // Another session coordinates this night: it is in use, nothing to undo.
        if (out?.code === 1 && out.stdout.includes('a noite já tem coordenador:')) {
          return finishLab(lab, 'none')
        }
        if (out?.code !== 0) return failed(lab, main)
        lab = { ...lab, fase: 'abrindo' }
      }
    }
    if (lab.fase === 'abrindo') await openLab(lab, main, settings, found)
  }

  /**
   * Starts the lab night (D3: never without a candidate), unless the flag is already on by another
   * way, or the window, the counts or the quota say no. True when it went on with it.
   */
  const beginLab = async (projectId: string, main: string, counts: Night) => {
    // On by /noite or another way: its night, which a renewing `ligar` would extend.
    if ((await script(main, 'noite-flag estado'))?.code !== 1) return false
    const found = await candidates(main)
    if (!found) return false
    const settings = todos().nightSettings[projectId]
    const now = new Date()
    if (!settings?.enabled || !windowEnd(now, settings.start, settings.end)) return false
    const input: StopInput = {
      now,
      settings,
      started: counts.started,
      failures: counts.failures,
      hasTask: found.ids.length + found.cand.length > 0,
      usage: null,
    }
    const reason = shouldStop(input) ?? shouldStop({ ...input, usage: await claudeUsage() })
    if (reason) {
      saveNight(projectId, { ...counts, stopped: reason })
      return false
    }
    const lab: LabNight = {
      projectId,
      night: counts.night,
      quem: `alethe:${counts.night}`,
      fase: 'ligando',
      ligou: true,
      tentativas: 0,
      terminalId: null,
      tabId: null,
      ligadaEm: now.getTime(),
    }
    await advanceLab(lab, main, settings, found)
    return true
  }

  /** Types an order into the coordinator tab and submits it; false when the terminal refused it. */
  const order = (key: string, text: string) =>
    writePty(key, `${text}\r`).then(
      () => true,
      () => false,
    )

  /**
   * The orders a running coordinator gets, each once a night: no other task (no time for one, or
   * the quota), and the close (15 min before the end, the task maximum in the diary, two failed
   * results in a row, or a take past its minutes). Orders, not locks: the lock is tomar's maximum.
   */
  const orderLab = async (
    lab: LabNight,
    main: string,
    key: string,
    settings: NightSettings,
    now: Date,
    end: Date,
  ) => {
    const hora = clock(end)
    const orders: { text: string; mark: Partial<LabNight> }[] = []
    if (lab.pausaEm === undefined) {
      const input: StopInput = {
        now,
        settings,
        started: 0,
        failures: 0,
        hasTask: true,
        usage: null,
      }
      // A quota that cannot be read sends no order, as it starts a task anyway.
      const reason = shouldStop(input) ?? shouldStop({ ...input, usage: await claudeUsage() })
      const motivo =
        reason === 'window' ? `sem tempo para uma tarefa até ${hora}` : reason && 'cota'
      if (motivo)
        orders.push({ text: labNightPause(motivo, hora), mark: { pausaEm: now.getTime() } })
    }
    if (lab.ordemEm === undefined) {
      const rounds =
        (await readDiary(diaryPath(main, lab.night)))?.entries.filter(
          (entry) => entry.round !== undefined,
        ) ?? []
      const failing =
        rounds.length >= 2 &&
        rounds.slice(-2).every((entry) => entry.result === 'falhou' || entry.result === 'parou')
      // The tasks ended tonight, as the lab's `encerradas`: a reap's stub ends no task.
      const ended = new Set(rounds.filter((entry) => !entry.reap).map((entry) => entry.task))
      const overdue = await overdueTakes(main, now.getTime(), settings.maxMinutesPerTask)
      if (
        now.getTime() >= end.getTime() - ORDEM_MS ||
        ended.size >= settings.maxTasks ||
        failing ||
        overdue.length > 0
      ) {
        orders.push({ text: labNightClose(hora, overdue), mark: { ordemEm: now.getTime() } })
      }
    }
    // Marked sent only once typed and saved: a refused or unsaved order is typed again next check.
    let next = lab
    for (const { text, mark } of orders) if (await order(key, text)) next = { ...next, ...mark }
    if (next !== lab && !(await persist(next))) {
      // setNightRun keeps the new state in memory even when the save fails: put the old one back.
      await todos()
        .setNightRun({ ...todos().nightRun, lab })
        .catch(() => {})
    }
  }

  /**
   * A lab night in progress: resumes a phase cut short (a restart, a failed try), follows the
   * coordinator tab by its process, sends its orders, and ends the night at the window's end.
   */
  const checkLab = async (saved: LabNight, afterRestart: boolean) => {
    // The flag lasts 12 h from its `ligar`: past that it went off by itself, the lock with it.
    if (saved.ligadaEm !== undefined && Date.now() - saved.ligadaEm >= NOITE_MS) {
      return finishLab(saved, 'window')
    }
    if (!useProjectsStore.getState().projects.some((project) => project.id === saved.projectId)) {
      return finishLab(saved, 'none')
    }
    const found = await checkoutsOf(saved.projectId)
    if (!found) return
    const { main } = found
    let lab = saved
    if (afterRestart && (lab.fase === 'abrindo' || lab.fase === 'aba')) {
      lab = { ...lab, retomadaEm: Date.now() }
      if (!(await persist(lab))) return
    }
    if (lab.limpeza) return release(lab, main, lab.limpeza)
    const settings = todos().nightSettings[lab.projectId]
    const now = new Date()
    const end = settings ? windowEnd(now, settings.start, settings.end) : null
    if (!settings || !end) {
      closeTab(lab)
      return release(lab, main, 'window')
    }
    if (lab.fase === 'ligando') {
      const code = (await script(main, 'noite-flag estado'))?.code
      if (code !== 0 && code !== 1) return failed(lab, main)
      // On already: `ligar` ran before the restart; off: it runs again.
      return advanceLab(code === 0 ? { ...lab, fase: 'tomando' } : lab, main, settings)
    }
    const { tab, key, entry } = labPty(lab)
    if (lab.fase === 'abrindo' && !tab) {
      // Another tab only while the night is on and still its own: /dia or another coordinator end it.
      const code = (await script(main, 'noite-flag estado'))?.code
      if (code === 1) return finishLab(lab, 'none')
      if (code !== 0) return failed(lab, main)
      return advanceLab({ ...lab, fase: 'tomando' }, main, settings)
    }
    if (lab.fase === 'tomando') return advanceLab(lab, main, settings)
    const at = now.getTime()
    const launchFailed = () => {
      closeTab(lab)
      return failed(lab, main, { fase: 'abrindo', terminalId: null, tabId: null })
    }
    if (lab.fase === 'abrindo') {
      if (entry?.alive) return void (await persist({ ...lab, fase: 'aba', iniciadaEm: at }))
      const since = Math.max(lab.abertaEm ?? 0, lab.retomadaEm ?? 0)
      if (entry || at - since >= ABRIR_MS) return launchFailed()
      return
    }
    // `aba`: the flag gone (/dia, its 12 h) leaves nothing to clean up.
    if ((await script(main, 'noite-flag estado'))?.code === 1) return finishLab(lab, 'none')
    // Only an exit the terminal recorded, or the tab removed, is the end of the coordinator.
    const exited = !tab || entry?.alive === false
    if (!exited && !entry) {
      // Not registered: a tab restored after a restart gets its time; one that never comes back failed.
      if (at - (lab.retomadaEm ?? 0) < ABRIR_MS) return
      return launchFailed()
    }
    if (exited || !key) {
      // A process that ends right after it came up never coordinated: a failed launch.
      if (at - (lab.iniciadaEm ?? 0) < INICIO_MS) return launchFailed()
      return release(lab, main, 'none')
    }
    await orderLab(lab, main, key, settings, now, end)
  }

  /** Starts the next free night task of the first project whose night may go on. */
  const startNext = async () => {
    for (const project of useProjectsStore.getState().projects) {
      const settings = todos().nightSettings[project.id]
      if (!settings?.enabled) continue
      const now = new Date()
      const night = nightDate(now)
      const saved = todos().nightRun.nights[project.id]
      const record = saved?.night === night ? saved : null
      if (record?.stopped) continue
      if (!inWindow(now, settings.start, settings.end)) {
        if (record) saveNight(project.id, { ...record, stopped: 'window' })
        continue
      }
      const registry = await loadRegistry(project.id)
      if (!registry) continue
      const counts: Night = record ?? {
        night,
        started: 0,
        failures: 0,
        stopped: null,
        attempted: [],
      }
      if (await modoCoordenador(registry.main)) {
        if (await beginLab(project.id, registry.main, counts)) return
        continue
      }
      const diary = await readDiary(diaryPath(registry.main, night))
      const pick = nextNightTask(registry.campaigns, diary, counts.attempted)
      const input: StopInput = {
        now,
        settings,
        started: counts.started,
        failures: counts.failures,
        hasTask: pick !== null,
        usage: null,
      }
      // Usage is read last, from the shared cache, only when a task would start; a usage that
      // cannot be read does not stop the night.
      const early = shouldStop(input)
      const usage = early ? null : await claudeUsage()
      const reason = early ?? shouldStop({ ...input, usage })
      if (reason || !pick) {
        saveNight(project.id, { ...counts, stopped: reason ?? 'none' })
        continue
      }
      await begin(project.id, registry, pick, counts, usage === null)
      return
    }
  }

  const interval = setInterval(() => void tick(), TICK_MS)
  const unsubscribe = useTodosStore.subscribe((state, previous) => {
    if (state.nightSettings !== previous.nightSettings) void tick()
  })
  const unlisten = listenFileChanged((path) => {
    if (watches.has(path)) void tick()
  })
  // The coordinator tab's process coming up or ending is seen at once, not at the next minute.
  const unsubscribeTerminals = useTerminalsStore.subscribe((state, previous) => {
    const lab = todos().nightRun.lab
    if (lab?.fase !== 'abrindo' && lab?.fase !== 'aba') return
    const { key } = labPty(lab)
    if (key && state.byPtyId[key]?.alive !== previous.byPtyId[key]?.alive) void tick()
  })
  void tick()

  return {
    tick,
    idle: () => pending ?? Promise.resolve(),
    stop: () => {
      stopped = true
      clearInterval(interval)
      clearTimeout(restTimer)
      unsubscribe()
      unsubscribeTerminals()
      watches.clear()
      void unlisten.then((off) => off()).catch(() => {})
    },
  }
}
