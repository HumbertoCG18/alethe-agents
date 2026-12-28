import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { OrchestratorJob } from '../../lib/tauri/orchestrator'
import type { ChatConversation, ChatToolBlock } from '../../lib/types'

vi.mock('../WorkerPane/useWorkerActivity', () => ({ useWorkerActivity: () => ({ items: [] }) }))

import { OrchestrationStep } from './ChatOrchestration'
import { EarlierAttempts } from './ChatOrchestrationHistory'
import { WorkerRow } from './ChatOrchestrationWorker'
import { OrchestrationDiagram } from './OrchestrationDiagram'

afterEach(cleanup)

const job = {
  id: 'job-35',
  agent: 'claude',
  status: 'done',
  spec: 'type: implementation',
  title: 'drop the veto',
  summary: '',
  outcome: null,
  seconds: 42,
} as OrchestratorJob

const worker = {
  key: job.id,
  job,
  agent: job.agent,
  model: null,
  effort: null,
  spec: job.spec,
  title: 'drop the veto',
  phase: 'done' as const,
}

const conv = { id: 'chat-1', agent: 'claude', messages: [] } as unknown as ChatConversation

it('names a worker by its task in the chat card', () => {
  render(<WorkerRow worker={worker} expanded={false} onToggle={() => undefined} />)
  expect(screen.getByText('drop the veto')).toBeTruthy()
  expect(screen.queryByText('type: implementation')).toBeNull()
})

it('names the workers of a call whose jobs are not on the board', () => {
  const tool = {
    kind: 'tool',
    id: 'tool-1',
    input: { tasks: ['first instruction', 'second instruction'], titles: ['drop the veto', ' '] },
  } as unknown as ChatToolBlock
  render(<OrchestrationStep tool={tool} conversationId={conv.id} checks={0} />)
  expect(screen.getByText('drop the veto')).toBeTruthy()
  expect(screen.getByText('second instruction')).toBeTruthy()
  expect(screen.queryByText('first instruction')).toBeNull()
})

it('names an earlier attempt by its task', () => {
  render(<EarlierAttempts attempts={[{ job, reason: 'error', takenBy: null }]} nextRun={null} />)
  expect(screen.getByText('drop the veto')).toBeTruthy()
})

it('names a worker by its task in the diagram', () => {
  render(
    <OrchestrationDiagram
      workers={[worker]}
      conv={conv}
      prompt=""
      settled
      onOpen={() => undefined}
      attempts={[]}
      look="explain"
    />,
  )
  expect(screen.getByText('drop the veto')).toBeTruthy()
})
