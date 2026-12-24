import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { TFunction } from '../../lib/i18n'
import type { OrchestratorRun } from '../../lib/orchestrator/orchestratorRuns'
import type { OrchestratorJob } from '../../lib/tauri/orchestrator'
import { RunBranch } from './RunBranch'

afterEach(cleanup)

const t = ((key: string) => key) as unknown as TFunction

const job = (patch: Partial<OrchestratorJob> = {}): OrchestratorJob =>
  ({
    id: 'job-36',
    agent: 'codex',
    spec: '',
    runLabel: null,
    role: null,
    playbook: null,
    native: false,
    status: 'running',
    seconds: 12,
    ...patch,
  }) as OrchestratorJob

const subagent = job({
  id: 'subagent:a25eabd84d585',
  native: true,
  spec: 'Rodada 3 do plano ALETHE-03',
})
const interrupted = job({ id: 'job-37', role: 'reviewer', status: 'interrupted' })

const run: OrchestratorRun = {
  id: 'run-1',
  label: 'Rodada 3',
  rules: null,
  jobs: [subagent, interrupted],
  counts: {} as OrchestratorRun['counts'],
  state: 'running',
}

function renderBranch() {
  return render(
    <RunBranch
      run={run}
      open
      selectedId={null}
      theme="dark"
      onToggle={vi.fn()}
      onSelectWorker={vi.fn()}
      onWorkerMenu={vi.fn()}
      t={t}
    />,
  )
}

describe('RunBranch rail row', () => {
  it('shows the run title, not the raw id, and keeps the id in the tooltip', () => {
    renderBranch()

    const row = screen.getByText('Rodada 3 do plano ALETHE-03').closest('button')
    expect(row).not.toBeNull()
    expect(row).toHaveAttribute('title', expect.stringContaining('subagent:a25eabd84d585'))
    expect(screen.queryByText('subagent:a25eabd84d585')).toBeNull()
  })

  it('keeps the status tooltip of the row', () => {
    renderBranch()

    const row = screen.getByText('reviewer · job-37').closest('button')
    expect(row).toHaveAttribute('title', expect.stringContaining('orchestrator.interruptedTitle'))
    expect(row).toHaveAttribute('title', expect.stringContaining('job-37'))
  })
})
