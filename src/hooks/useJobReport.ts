import { useEffect, useState } from 'react'

import { type OrchestratorJob, orchestratorJobReport } from '../lib/tauri/orchestrator'

const ACTIVE_STATUSES: ReadonlySet<OrchestratorJob['status']> = new Set([
  'queued',
  'running',
  'blocked',
])

type FetchedReport = { jobId: string; turn?: number; summary: string; report: string }

/**
 * The whole report of a worker that has stopped; the live `summary` only keeps its last characters.
 * Until the fetch lands, or when it fails, the summary stands in.
 */
export function useJobReport(job: OrchestratorJob): string {
  const wanted = !job.native && !ACTIVE_STATUSES.has(job.status)
  const [fetched, setFetched] = useState<FetchedReport | null>(null)

  useEffect(() => {
    if (!wanted) return
    // A reply that arrives after the worker changed, or the panel closed, is dropped. The turn
    // is part of the key: two turns can end on the same last characters.
    let current = true
    orchestratorJobReport(job.id).then(
      (report) => {
        if (current) setFetched({ jobId: job.id, turn: job.turn, summary: job.summary, report })
      },
      () => undefined,
    )
    return () => {
      current = false
    }
  }, [wanted, job.id, job.turn, job.summary])

  return fetched?.jobId === job.id && fetched.turn === job.turn && fetched.summary === job.summary
    ? fetched.report
    : job.summary
}
