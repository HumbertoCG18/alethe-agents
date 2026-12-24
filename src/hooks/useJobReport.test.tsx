import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { OrchestratorJob } from '../lib/tauri/orchestrator'

const bridge = vi.hoisted(() => ({
  report: vi.fn(async (_jobId: string) => ''),
}))

vi.mock('../lib/tauri/orchestrator', () => ({
  orchestratorJobReport: (jobId: string) => bridge.report(jobId),
}))

import { useJobReport } from './useJobReport'

afterEach(() => {
  cleanup()
  bridge.report.mockReset()
})

const job = (patch: Partial<OrchestratorJob> = {}): OrchestratorJob =>
  ({
    id: 'job-01',
    status: 'done',
    native: false,
    summary: 'the tail',
    turn: 1,
    ...patch,
  }) as OrchestratorJob

function deferred(): { promise: Promise<string>; resolve: (text: string) => void } {
  let resolve: (text: string) => void = () => undefined
  const promise = new Promise<string>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('useJobReport', () => {
  it('gives a stopped worker its whole report once it arrives', async () => {
    bridge.report.mockResolvedValue('the whole report')
    const { result } = renderHook(() => useJobReport(job()))
    expect(result.current).toBe('the tail')
    await waitFor(() => expect(result.current).toBe('the whole report'))
  })

  it('keeps the live summary while the worker runs, asking for nothing', () => {
    const { result } = renderHook(() => useJobReport(job({ status: 'running' })))
    expect(result.current).toBe('the tail')
    expect(bridge.report).not.toHaveBeenCalled()
  })

  it('asks for nothing from a native subagent', () => {
    renderHook(() => useJobReport(job({ native: true })))
    expect(bridge.report).not.toHaveBeenCalled()
  })

  it('keeps the summary when the fetch fails', async () => {
    bridge.report.mockRejectedValue(new Error('gone'))
    const { result } = renderHook(() => useJobReport(job()))
    await act(async () => undefined)
    expect(bridge.report).toHaveBeenCalledTimes(1)
    expect(result.current).toBe('the tail')
  })

  it('asks again when the summary of a stopped worker changes', async () => {
    bridge.report.mockResolvedValueOnce('first report').mockResolvedValueOnce('second report')
    const { result, rerender } = renderHook(({ current }) => useJobReport(current), {
      initialProps: { current: job() },
    })
    await waitFor(() => expect(result.current).toBe('first report'))
    rerender({ current: job({ summary: 'new tail' }) })
    await waitFor(() => expect(result.current).toBe('second report'))
    expect(bridge.report).toHaveBeenCalledTimes(2)
  })

  it('does not show the earlier report when the next turn ends on the same tail', async () => {
    bridge.report.mockResolvedValueOnce('first report').mockRejectedValueOnce(new Error('gone'))
    const { result, rerender } = renderHook(({ current }) => useJobReport(current), {
      initialProps: { current: job() },
    })
    await waitFor(() => expect(result.current).toBe('first report'))
    rerender({ current: job({ turn: 2 }) })
    expect(result.current).toBe('the tail')
    await act(async () => undefined)
    expect(bridge.report).toHaveBeenCalledTimes(2)
    expect(result.current).toBe('the tail')
  })

  it('drops a report that arrives after the person moved to another worker', async () => {
    const first = deferred()
    bridge.report.mockReturnValueOnce(first.promise).mockResolvedValueOnce('job-02 report')
    const { result, rerender } = renderHook(({ current }) => useJobReport(current), {
      initialProps: { current: job({ id: 'job-01', summary: 'one tail' }) },
    })
    rerender({ current: job({ id: 'job-02', summary: 'two tail' }) })
    await waitFor(() => expect(result.current).toBe('job-02 report'))
    await act(async () => first.resolve('job-01 report'))
    expect(result.current).toBe('job-02 report')
  })
})
