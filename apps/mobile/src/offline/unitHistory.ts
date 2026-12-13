import type { QueryClient } from '@tanstack/react-query';

import { JobDetailSchema, type AssetDetail, type AssetHistoryItem, type JobDetail } from '@/api/schemas';

import type { SqlDatabase } from './database';

/** Equipment and jobs have independent versions. Preserve the access
 * on existing entries. A summary never grants access to the job. */
function merge(unit: AssetDetail, jobs: ReadonlyMap<string, JobDetail>) {
  let changed = false;
  const seen = new Set<string>();
  const history: AssetHistoryItem[] = unit.history.flatMap(item => {
    seen.add(item.job_id);
    const job = jobs.get(item.job_id);
    if (!job || !item.can_open_job || job.version <= (item.job_version ?? 0)) return [item];
    changed = true;
    if (job.asset_id !== unit.id) return [];
    const entry = {
      ...item, job_version: job.version, status: job.status, reported_fault: job.reported_fault,
    };
    // A replacement report cannot inherit the cause or outcome of the old one.
    if (job.fix_record_id !== undefined && job.fix_record_id !== (item.fix_record_id ?? null)) {
      return [{ ...entry, fix_record_id: job.fix_record_id, session_id: null, root_cause: null, outcome: null }];
    }
    return [entry];
  });
  // A full job downloaded since the last unit read can also be a new
  // visit. Require both links and never replace a restricted summary.
  const retained = history.length;
  for (const job of jobs.values()) {
    if (seen.has(job.id) || job.asset_id !== unit.id || job.asset?.id !== unit.id) continue;
    history.push({
      job_id: job.id, job_version: job.version, opened_at: job.opened_at, status: job.status,
      reported_fault: job.reported_fault, can_open_job: true, fix_record_id: job.fix_record_id,
    });
  }
  if (history.length > retained) {
    history.sort((a, b) => Date.parse(b.opened_at) - Date.parse(a.opened_at) || b.job_id.localeCompare(a.job_id));
    changed = true;
  }
  return changed ? { ...unit, history } : unit;
}

export async function latestUnitHistory(db: SqlDatabase, unit: AssetDetail, asOf: string) {
  // Use the download time for records saved before job versions were included.
  const newer = await db.getAllAsync<{ payload_json: string }>(`
    WITH visits AS (
      SELECT json_extract(value, '$.job_id') AS id, json_extract(value, '$.job_version') AS version,
        json_extract(value, '$.can_open_job') AS permitted FROM json_each(?)
    )
    SELECT j.payload_json FROM visits v JOIN cached_jobs j ON j.id = v.id
    WHERE v.permitted = 1 AND (json_extract(j.payload_json, '$.version') > v.version OR (v.version IS NULL AND j.updated_at > ?))
    UNION ALL
    SELECT payload_json FROM cached_jobs
    WHERE updated_at > ? AND json_extract(payload_json, '$.asset_id') = ? AND id NOT IN (SELECT id FROM visits)
  `, [JSON.stringify(unit.history), asOf, asOf, unit.id]);
  if (!newer.length) return unit;
  const jobs = new Map<string, JobDetail>();
  for (const row of newer) {
    const job = JobDetailSchema.safeParse(JSON.parse(row.payload_json));
    if (job.success) jobs.set(job.data.id, job.data);
  }
  return merge(unit, jobs);
}

/** Keep a mounted or recently opened unit in step with a newer visit
 * without passing a job update off as a fresh equipment download. */
export function refreshUnitHistory(client: QueryClient, jobs: ReadonlyMap<string, JobDetail>) {
  for (const query of client.getQueryCache().findAll({ queryKey: ['asset'] })) {
    const { data, status, dataUpdatedAt } = query.state;
    if (!data || status !== 'success') continue;
    const unit = data as AssetDetail;
    if (!unit.history) continue;
    const next = merge(unit, jobs);
    if (next !== unit) client.setQueryData(query.queryKey, next, { updatedAt: dataUpdatedAt });
  }
}
