import { nanoid } from 'nanoid'
import { create } from 'zustand'

import {
  DEFAULT_NIGHT_SETTINGS,
  type NightSettings,
  type StopReason,
} from '../../lib/nightScheduler'
import type { PluginStorage } from '../../lib/plugins'
import {
  DEFAULT_TODOS,
  normalizeTodoTags,
  normalizeTodoTitle,
  reorderTodoItems,
} from '../../lib/todos'
import type { TodoItem } from '../../lib/types'

const TODOS_KEY = 'todos'
const STORAGE_PATH_KEY = 'storagePath'
const ACTIVE_CAMPAIGNS_KEY = 'activeCampaigns'
const TAB_KEY = 'tab'
const NIGHT_SETTINGS_KEY = 'nightSettings'
const NIGHT_RUN_KEY = 'nightRun'
const SECTION_ORDER_KEY = 'sectionOrder'

/** The Todo panel's tabs: campaign tasks, the night, and your own list. */
export const TODO_TABS = ['tasks', 'night', 'personal'] as const
export type TodoTab = (typeof TODO_TABS)[number]

/** The Tasks tab's sections in their default order. */
const TODO_SECTIONS = ['pending', 'active', 'findings', 'campaigns', 'completed'] as const
type TodoSection = (typeof TODO_SECTIONS)[number]

const isTodoSection = (id: string): id is TodoSection =>
  (TODO_SECTIONS as readonly string[]).includes(id)

/**
 * The sections in `saved` order; a missing one takes its default index, an unknown one goes. An
 * order saved before the tabs had `list` where Active is, and the night card, now in its own tab.
 */
export function orderedSections(saved: readonly string[] | undefined): TodoSection[] {
  const order = [...new Set(saved?.map((id) => (id === 'list' ? 'active' : id)))].filter(
    isTodoSection,
  )
  TODO_SECTIONS.forEach((id, index) => {
    if (!order.includes(id)) order.splice(index, 0, id)
  })
  return order
}

/**
 * The night scheduler's state, kept so a restart never starts a task twice: the one task running
 * across all projects, and each project's latest night (its date, tasks started, `falhou`/`parou`
 * in a row, why it ended, and every task attempted, which is never picked again that night).
 */
export type NightRun = {
  current: {
    projectId: string
    campaignId: string
    taskId: string
    /** Null until the tab exists: the start is saved before the tab is opened. */
    terminalId: string | null
    tabId: string | null
    startedAt: number
    /** Fixed at the start: the task's maximum, or the window end when sooner. */
    deadline: number
    /** Claude's usage could not be read when it started. */
    quotaUnread?: boolean
    /** The `parou` line whose write failed once, retried once. */
    pendingStop?: string
  } | null
  nights: Record<
    string,
    {
      night: string
      started: number
      failures: number
      stopped: StopReason | null
      attempted: string[]
    }
  >
  /**
   * The lab night the Alethe coordinates (agent-workflow-lab#1087), one per machine, apart from
   * `current`: each phase is saved before its call to the lab script, so a restart resumes it.
   */
  lab?: LabNight | null
}

export const LAB_PHASES = ['ligando', 'tomando', 'abrindo', 'aba', 'fim'] as const

export type LabNight = {
  projectId: string
  /** `nightDate` of the night it started. */
  night: string
  /** The coordinator identity, `alethe:<night>`. */
  quem: string
  fase: (typeof LAB_PHASES)[number]
  /** It ran `noite-flag ligar`, so only it turns the flag off. */
  ligou: boolean
  /** Failed launches tonight; the third one cleans up. */
  tentativas: number
  terminalId: string | null
  tabId: string | null
  abertaEm?: number
  iniciadaEm?: number
  /** When the closing order was typed into the tab. */
  ordemEm?: number
  /** When the order to take no other task was typed into the tab. */
  pausaEm?: number
  /** When it began, before `noite-flag ligar`: past the flag's 12 h the record is left alone. */
  ligadaEm?: number
  /** When a restart found it in progress: a restored tab gets its time to come back from here. */
  retomadaEm?: number
  /** A cleanup whose `desligar` did not go through, retried at each check with this reason. */
  limpeza?: StopReason
}

const STOP_REASONS: readonly StopReason[] = ['window', 'none', 'max', 'failures', 'quota', 'diary']

const EMPTY_NIGHT_RUN: NightRun = { current: null, nights: {} }

function readLabNight(lab: unknown): LabNight | null {
  const valid =
    isRecord(lab) &&
    ['projectId', 'night', 'quem'].every((key) => typeof lab[key] === 'string') &&
    (LAB_PHASES as readonly unknown[]).includes(lab.fase) &&
    typeof lab.ligou === 'boolean' &&
    typeof lab.tentativas === 'number' &&
    ['terminalId', 'tabId'].every((key) => lab[key] === null || typeof lab[key] === 'string') &&
    ['abertaEm', 'iniciadaEm', 'ordemEm', 'pausaEm', 'ligadaEm', 'retomadaEm'].every(
      (key) => lab[key] === undefined || typeof lab[key] === 'number',
    ) &&
    (lab.limpeza === undefined || STOP_REASONS.includes(lab.limpeza as StopReason))
  return valid ? (lab as LabNight) : null
}

type TodosState = {
  todos: TodoItem[]
  storagePath: string
  /** The last active campaign of each project, by project id. */
  activeCampaigns: Record<string, string>
  /** The tab last shown, in any project. */
  tab: TodoTab
  /** Modo noite, by project id; a project without an entry has it off. */
  nightSettings: Record<string, NightSettings>
  nightRun: NightRun
  /** The Todo sections' order by project id; a project without one has the default order. */
  sectionOrder: Record<string, string[]>
  hydrated: boolean
  createTodo: (title: string, tags?: string[], projectId?: string) => TodoItem | null
  createTodoFromPullRequest: (
    pr: { number: number; title: string; url: string; repo: string },
    projectId?: string,
  ) => TodoItem
  renameTodo: (id: string, title: string) => void
  updateTodoTags: (id: string, tags: string[]) => void
  setTodoProject: (id: string, projectId: string | null | undefined) => void
  toggleTodo: (id: string) => void
  deleteTodo: (id: string) => void
  reorderTodo: (draggedId: string, targetId: string) => void
  resetTodosToDefault: () => void
  setStoragePath: (path: string) => void
  rememberCampaign: (projectId: string, campaignId: string) => void
  setTab: (tab: TodoTab) => void
  /** Saves a project's Modo noite; an ended night is reconsidered with the new settings. */
  setNightSettings: (projectId: string, settings: NightSettings) => void
  /** Sets the run state and resolves once it is saved; rejects when the save fails. */
  setNightRun: (run: NightRun) => Promise<void>
  /** Saves a project's section order; null puts the default back. */
  setSectionOrder: (projectId: string, order: string[] | null) => void
}

let storage: PluginStorage | null = null

function persistTodos(todos: TodoItem[]) {
  void storage?.set(TODOS_KEY, todos)
}

export const useTodosStore = create<TodosState>((set, get) => {
  const write = (todos: TodoItem[]) => {
    persistTodos(todos)
    set({ todos })
  }

  return {
    todos: [],
    storagePath: '',
    activeCampaigns: {},
    tab: 'tasks',
    nightSettings: {},
    nightRun: EMPTY_NIGHT_RUN,
    sectionOrder: {},
    hydrated: false,

    createTodo: (rawTitle, rawTags = [], projectId) => {
      const title = normalizeTodoTitle(rawTitle)
      if (!title) return null
      const todo: TodoItem = {
        id: nanoid(),
        title,
        completed: false,
        tags: normalizeTodoTags(rawTags),
        ...(projectId ? { projectId } : {}),
      }
      const todos = get().todos
      const completedIndex = todos.findIndex((item) => item.completed)
      const insertAt = completedIndex === -1 ? todos.length : completedIndex
      write([...todos.slice(0, insertAt), todo, ...todos.slice(insertAt)])
      return todo
    },

    createTodoFromPullRequest: (pr, projectId) => {
      const existing = get().todos.find(
        (item) => item.prRepo === pr.repo && item.prNumber === pr.number,
      )
      if (existing) return existing
      const todo: TodoItem = {
        id: nanoid(),
        title: normalizeTodoTitle(`PR #${pr.number}: ${pr.title}`),
        completed: false,
        tags: ['pr'],
        ...(projectId ? { projectId } : {}),
        prUrl: pr.url,
        prNumber: pr.number,
        prRepo: pr.repo,
      }
      const todos = get().todos
      const completedIndex = todos.findIndex((item) => item.completed)
      const insertAt = completedIndex === -1 ? todos.length : completedIndex
      write([...todos.slice(0, insertAt), todo, ...todos.slice(insertAt)])
      return todo
    },

    renameTodo: (id, rawTitle) => {
      const title = normalizeTodoTitle(rawTitle)
      if (!title) return
      write(get().todos.map((item) => (item.id === id ? { ...item, title } : item)))
    },

    updateTodoTags: (id, tags) =>
      write(
        get().todos.map((item) =>
          item.id === id ? { ...item, tags: normalizeTodoTags(tags) } : item,
        ),
      ),

    setTodoProject: (id, projectId) =>
      write(
        get().todos.map((item) => {
          if (item.id !== id) return item
          const next = { ...item }
          if (projectId) next.projectId = projectId
          else delete next.projectId
          return next
        }),
      ),

    toggleTodo: (id) => {
      const todos = get().todos
      const current = todos.find((item) => item.id === id)
      if (!current) return
      const changed = { ...current, completed: !current.completed }
      const remaining = todos.filter((item) => item.id !== id)
      if (changed.completed) {
        write([...remaining, changed])
        return
      }
      const completedIndex = remaining.findIndex((item) => item.completed)
      const insertAt = completedIndex === -1 ? remaining.length : completedIndex
      write([...remaining.slice(0, insertAt), changed, ...remaining.slice(insertAt)])
    },

    deleteTodo: (id) => write(get().todos.filter((item) => item.id !== id)),

    reorderTodo: (draggedId, targetId) => write(reorderTodoItems(get().todos, draggedId, targetId)),

    resetTodosToDefault: () => write(DEFAULT_TODOS.map((item) => ({ ...item, id: nanoid() }))),

    setStoragePath: (path) => {
      void storage?.set(STORAGE_PATH_KEY, path)
      set({ storagePath: path })
    },

    rememberCampaign: (projectId, campaignId) => {
      const activeCampaigns = { ...get().activeCampaigns, [projectId]: campaignId }
      void storage?.set(ACTIVE_CAMPAIGNS_KEY, activeCampaigns)
      set({ activeCampaigns })
    },

    setTab: (tab) => {
      void storage?.set(TAB_KEY, tab)
      set({ tab })
    },

    setNightSettings: (projectId, settings) => {
      const nightSettings = { ...get().nightSettings, [projectId]: settings }
      const { nightRun } = get()
      const night = nightRun.nights[projectId]
      if (night?.stopped) {
        get()
          .setNightRun({
            ...nightRun,
            nights: { ...nightRun.nights, [projectId]: { ...night, stopped: null } },
          })
          .catch(() => {})
      }
      void storage?.set(NIGHT_SETTINGS_KEY, nightSettings)
      set({ nightSettings })
    },

    setNightRun: (nightRun) => {
      set({ nightRun })
      return storage ? storage.set(NIGHT_RUN_KEY, nightRun) : Promise.resolve()
    },

    setSectionOrder: (projectId, order) => {
      const { [projectId]: _previous, ...others } = get().sectionOrder
      const sectionOrder = order ? { ...others, [projectId]: order } : others
      void storage?.set(SECTION_ORDER_KEY, sectionOrder)
      set({ sectionOrder })
    },
  }
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Stored settings over the defaults, so a field added later reads as its default. */
function readNightSettings(value: unknown): Record<string, NightSettings> {
  if (!isRecord(value)) return {}
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, settings]) => isRecord(settings))
      .map(([projectId, settings]) => [
        projectId,
        { ...DEFAULT_NIGHT_SETTINGS, ...(settings as Partial<NightSettings>) },
      ]),
  )
}

function readNightRun(value: unknown): NightRun {
  if (!isRecord(value) || !isRecord(value.nights)) return EMPTY_NIGHT_RUN
  const current = value.current
  const valid =
    isRecord(current) &&
    ['projectId', 'campaignId', 'taskId'].every((key) => typeof current[key] === 'string') &&
    ['terminalId', 'tabId'].every(
      (key) => current[key] === null || typeof current[key] === 'string',
    ) &&
    typeof current.startedAt === 'number' &&
    typeof current.deadline === 'number'
  const nights = Object.fromEntries(
    Object.entries(value.nights)
      .filter(([, night]) => isRecord(night))
      .map(([projectId, night]) => {
        const record = night as NightRun['nights'][string]
        const attempted = Array.isArray(record.attempted) ? record.attempted : []
        return [projectId, { ...record, attempted }]
      }),
  )
  const lab = readLabNight(value.lab)
  return {
    current: valid ? (current as NightRun['current']) : null,
    nights,
    ...(lab ? { lab } : {}),
  }
}

/** Each project's stored order, without what is not a list of ids: none before it was saved. */
function readSectionOrder(value: unknown): Record<string, string[]> {
  if (!isRecord(value)) return {}
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
      .map(([projectId, order]) => [
        projectId,
        order.filter((id): id is string => typeof id === 'string'),
      ]),
  )
}

/**
 * Loads the plugin's own record, falling back to whatever the pre-plugin core
 * had stored. The legacy values are copied, never cleared: if this plugin is
 * removed the user's list is still in `projects.json`.
 */
export async function hydrateTodos(
  pluginStorage: PluginStorage,
  legacy: { todos: TodoItem[]; storagePath: string },
): Promise<void> {
  storage = pluginStorage
  const record = await pluginStorage.read()

  const stored = Array.isArray(record[TODOS_KEY]) ? (record[TODOS_KEY] as TodoItem[]) : null
  const todos = stored ?? legacy.todos
  const storagePath =
    typeof record[STORAGE_PATH_KEY] === 'string'
      ? (record[STORAGE_PATH_KEY] as string)
      : legacy.storagePath
  // An id that is not a campaign of the registry is ignored when read, so no deeper check here.
  const saved = record[ACTIVE_CAMPAIGNS_KEY]
  const activeCampaigns =
    typeof saved === 'object' && saved !== null ? (saved as Record<string, string>) : {}

  const tab = TODO_TABS.find((item) => item === record[TAB_KEY]) ?? 'tasks'

  useTodosStore.setState({
    todos,
    storagePath,
    activeCampaigns,
    tab,
    nightSettings: readNightSettings(record[NIGHT_SETTINGS_KEY]),
    nightRun: readNightRun(record[NIGHT_RUN_KEY]),
    sectionOrder: readSectionOrder(record[SECTION_ORDER_KEY]),
    hydrated: true,
  })

  if (!stored && legacy.todos.length > 0) await pluginStorage.set(TODOS_KEY, legacy.todos)
  if (record[STORAGE_PATH_KEY] === undefined && legacy.storagePath) {
    await pluginStorage.set(STORAGE_PATH_KEY, legacy.storagePath)
  }
}

export function resetTodosStoreForTests(): void {
  storage = null
  useTodosStore.setState({
    todos: [],
    storagePath: '',
    activeCampaigns: {},
    tab: 'tasks',
    nightSettings: {},
    nightRun: EMPTY_NIGHT_RUN,
    sectionOrder: {},
    hydrated: false,
  })
}
