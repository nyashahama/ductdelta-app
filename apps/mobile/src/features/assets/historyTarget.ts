import type { AssetDetail } from '@/api/schemas';

export type SavedLinks = { jobs: ReadonlySet<string>; reports: ReadonlyMap<string, string> };

/** A shared equipment summary does not grant access to its job. A
 * technician may still read a report they confirmed before reassignment. */
export function historyTarget(entry: AssetDetail['history'][number], saved?: SavedLinks) {
  const { job_id, fix_record_id } = entry;
  const report = fix_record_id && (!saved || saved.reports.get(fix_record_id) === job_id);
  const job = entry.can_open_job && (!saved || saved.jobs.has(job_id));
  if (report && (entry.status === 'closed' || !job)) return { kind: 'report', id: fix_record_id } as const;
  return job ? { kind: 'job', id: job_id } as const : null;
}
