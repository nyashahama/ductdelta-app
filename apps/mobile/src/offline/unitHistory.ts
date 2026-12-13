import type { QueryClient } from '@tanstack/react-query';

import { JobDetailSchema, type AssetDetail, type JobDetail } from '@/api/schemas';

import type { SqlDatabase } from './database';

/** Equipment and jobs have independent versions. Patch only an existing
 * authorised entry. A summary never grants access to the underlying job. */
function merge(unit: AssetDetail, jobs: ReadonlyMap<string, JobDetail>) {
  let changed = false;
  const history = unit.history.flatMap(item => {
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
  return changed ? { ...unit, history } : unit;
}

export async function latestUnitHistory(db: SqlDatabase, unit: AssetDetail, asOf: string) {
  if (!unit.history.length) return unit;
  // Use the download time for records saved before job versions were included.
  const newer = await db.getAllAsync<{ payload_json: string }>(`
    SELECT j.payload_json FROM json_each(?) e JOIN cached_jobs j ON j.id = json_extract(e.value, '$.job_id')
    WHERE json_extract(e.value, '$.can_open_job') = 1 AND (
      json_extract(j.payload_json, '$.version') > json_extract(e.value, '$.job_version')
      OR (json_extract(e.value, '$.job_version') IS NULL AND j.updated_at > ?)
    )`, [JSON.stringify(unit.history), asOf]);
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
    if (!unit.history?.length) continue;
    const next = merge(unit, jobs);
    if (next !== unit) client.setQueryData(query.queryKey, next, { updatedAt: dataUpdatedAt });
  }
}
