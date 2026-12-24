import { describe, expect, it } from 'vitest'

import type { OrchestratorJob } from '../../lib/tauri/orchestrator'
import { jobName, jobNameTitle } from './nodeFormat'

const job = (patch: Partial<OrchestratorJob> = {}): OrchestratorJob =>
  ({
    id: 'job-36',
    spec: '',
    runLabel: null,
    role: null,
    playbook: null,
    native: false,
    ...patch,
  }) as OrchestratorJob

describe('jobName', () => {
  it('names a Claude subagent by its description', () => {
    const subagent = job({
      id: 'subagent:a25eabd84d585',
      native: true,
      spec: 'Rodada 3 do plano ALETHE-03\nmais detalhe',
    })
    expect(jobName(subagent)).toBe('Rodada 3 do plano ALETHE-03')
  })

  it('names a background command by its description, else by the command', () => {
    const background = job({ id: 'background:bf3m9fjuy', native: true, spec: 'npm run dev' })
    expect(jobName(background)).toBe('npm run dev')
    expect(jobName(job({ id: 'background:bf3m9fjuy', native: true, runLabel: 'Servidor' }))).toBe(
      'Servidor',
    )
  })

  it('names a delegated worker by its role and id', () => {
    expect(jobName(job({ role: 'reviewer' }))).toBe('reviewer · job-36')
  })

  it('falls back to the playbook role, then to the playbook phase', () => {
    const withRole = job({
      playbook: { id: 'p', name: null, phase: 'build', role: 'coder', tier: null, profile: null },
    })
    expect(jobName(withRole)).toBe('coder · job-36')
    const withPhase = job({
      playbook: { id: 'p', name: null, phase: 'build', role: null, tier: null, profile: null },
    })
    expect(jobName(withPhase)).toBe('build · job-36')
  })

  it('shows the id alone when nothing names the worker', () => {
    expect(jobName(job())).toBe('job-36')
  })
})

describe('jobNameTitle', () => {
  it('adds the id to a native title, which does not carry it', () => {
    const subagent = job({
      id: 'subagent:a25eabd84d585',
      native: true,
      spec: 'Rodada 3 do plano ALETHE-03',
    })
    expect(jobNameTitle(subagent)).toBe('Rodada 3 do plano ALETHE-03\nsubagent:a25eabd84d585')
  })

  it('gives a delegated worker its name alone, since the name already holds the id', () => {
    expect(jobNameTitle(job({ role: 'reviewer' }))).toBe('reviewer · job-36')
  })
})
