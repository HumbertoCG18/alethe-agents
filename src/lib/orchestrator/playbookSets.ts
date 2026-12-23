import {
  DEFAULT_ROUTING_SETTINGS,
  type OrchestrationRole,
  type OrchestrationSettings,
  type PlaybookSet,
  type PlaybookSetRoles,
  type Preferences,
} from '../types'
import { normalizeOrchestrationSettings } from './orchestrationSettings'

/** The set in force as the app knows it: `unreadable` when the first read of the file failed. */
export type KnownPlaybookSet = PlaybookSet | 'unreadable' | null

const OWN_ROLE_SETS = ['lab', 'custom'] as const

const LAB_CODEX_MODEL = 'gpt-6.3-astra'
const LAB_TIMEOUT_SECONDS = 600
const LAB_VALIDATOR_TIMEOUT_SECONDS = 1800

const codexRole = (
  name: string,
  effort: string,
  timeoutSeconds: number = LAB_TIMEOUT_SECONDS,
): OrchestrationRole => ({
  name,
  agent: 'codex',
  model: LAB_CODEX_MODEL,
  effort,
  readOnly: true,
  timeoutSeconds,
})

const claudeRole = (name: string, model: string): OrchestrationRole => ({
  name,
  agent: 'claude',
  model,
  effort: 'high',
  readOnly: false,
  timeoutSeconds: LAB_TIMEOUT_SECONDS,
})

/** The roles the Lab playbook names, until the person edits them. */
export const LAB_ROLES: OrchestrationRole[] = [
  codexRole('reviewer', 'medium'),
  codexRole('reviewer-high', 'high'),
  codexRole('planner-t1', 'medium'),
  codexRole('planner-t2', 'high'),
  codexRole('planner-t3', 'high'),
  codexRole('leitor', 'medium'),
  codexRole('validador-externo', 'high', LAB_VALIDATOR_TIMEOUT_SECONDS),
  claudeRole('executor-t1', 'haiku'),
  claudeRole('executor-t2', 'sonnet'),
  claudeRole('executor-t3', 'opus'),
]

// The Lab has no rules: its playbook always names the role.
const LAB_BUNDLED: PlaybookSetRoles['lab'] = {
  roles: LAB_ROLES,
  routing: { ...DEFAULT_ROUTING_SETTINGS, preset: 'custom', rules: [] },
}

/** The settings that hold while `set` is in force; limits and strategy are shared by every set. */
export function effectiveOrchestration(
  orchestration: OrchestrationSettings,
  setRoles: PlaybookSetRoles,
  set: KnownPlaybookSet,
): OrchestrationSettings {
  if (set !== 'lab' && set !== 'custom') return orchestration
  const own = setRoles[set] ?? (set === 'lab' ? LAB_BUNDLED : undefined)
  return own ? { ...orchestration, roles: own.roles, routing: own.routing } : orchestration
}

/** The preference patch an edit makes while `set` is in force. */
export function orchestrationEdit(
  preferences: Pick<Preferences, 'orchestration' | 'playbookSetRoles'>,
  set: KnownPlaybookSet,
  patch: Partial<OrchestrationSettings>,
): Partial<Preferences> {
  const { orchestration, playbookSetRoles } = preferences
  const { roles, routing, ...shared } = patch
  if ((set !== 'lab' && set !== 'custom') || (!roles && !routing)) {
    return { orchestration: { ...orchestration, ...patch } }
  }
  const current = effectiveOrchestration(orchestration, playbookSetRoles, set)
  return {
    orchestration: { ...orchestration, ...shared },
    playbookSetRoles: {
      ...playbookSetRoles,
      [set]: { roles: roles ?? current.roles, routing: routing ?? current.routing },
    },
  }
}

/** Per-set roles read from disk, cleaned the same way as `orchestration`. */
export function normalizePlaybookSetRoles(raw: unknown): PlaybookSetRoles {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const cleaned: PlaybookSetRoles = {}
  for (const set of OWN_ROLE_SETS) {
    const entry = source[set]
    if (!entry || typeof entry !== 'object') continue
    const { roles, routing } = normalizeOrchestrationSettings(entry)
    cleaned[set] = { roles, routing }
  }
  return cleaned
}
