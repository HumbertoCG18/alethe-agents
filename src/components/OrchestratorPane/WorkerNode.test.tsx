import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { TFunction } from '../../lib/i18n'
import type { GraphNode } from '../../lib/orchestrator/orchestratorGraph'
import type { OrchestratorJob } from '../../lib/tauri/orchestrator'
import { WorkerNode } from './WorkerNode'

afterEach(cleanup)

const t = ((key: string) => key) as unknown as TFunction

const job = (patch: Partial<OrchestratorJob> = {}): OrchestratorJob =>
  ({
    id: 'subagent:a25eabd84d585',
    agent: 'claude',
    spec: 'Rodada 3 do plano ALETHE-03',
    summary: '',
    runLabel: null,
    role: null,
    playbook: null,
    native: true,
    status: 'running',
    seconds: 12,
    costUsd: null,
    ...patch,
  }) as OrchestratorJob

function renderWorker(patch: Partial<OrchestratorJob>) {
  return render(
    <WorkerNode
      job={job(patch)}
      node={{ x: 0, y: 0, width: 240 } as GraphNode}
      selected={false}
      answering={false}
      theme="dark"
      shortcuts={[]}
      onSelect={vi.fn()}
      onAnswer={vi.fn()}
      onStop={vi.fn()}
      onShortcut={vi.fn()}
      onContextMenu={vi.fn()}
      bind={vi.fn()}
      t={t}
    />,
  )
}

describe('WorkerNode card', () => {
  it('shows a subagent name once when it has no summary', () => {
    renderWorker({})

    expect(screen.getAllByText('Rodada 3 do plano ALETHE-03')).toHaveLength(1)
  })

  it('shows a summary line that differs from the name', () => {
    renderWorker({ summary: 'Lendo o plano' })

    expect(screen.getByText('Rodada 3 do plano ALETHE-03')).toBeInTheDocument()
    expect(screen.getByText('Lendo o plano')).toBeInTheDocument()
  })
})
