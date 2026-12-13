import { JobDetailSchema, type Job, type JobDetail, type User } from '@/api/schemas';
import { ownsData, type LocalStore } from '@/offline/database';
import { currentUnit, savedLocations } from '@/offline/locations';
import type { OutboxRow } from '@/offline/outbox';
import type { SiteChoice } from '@/offline/siteDrafts';
import { equipmentName } from '@/ui/format';

import { hasPendingAbandon, hasPendingClose } from './jobView';
import { mergeJobs, type JobListItem } from './queuedJobs';

export type Scope = 'me' | 'anyone';

/** Include earlier pages even if the technician never opened each job. */
export async function savedVisits(store: LocalStore, user: Pick<User, 'id' | 'role'>, scope: Scope): Promise<JobDetail[]> {
  return store.write(async db => {
    if (!await ownsData(db, user.id)) return [];
    const rows = await db.getAllAsync<{ payload: string }>(`
      SELECT payload_json AS payload FROM cached_jobs
      UNION ALL
      SELECT j.value FROM sync_meta AS m, json_each(m.value, '$.payload.items') AS j
      WHERE m.key GLOB 'doc:jobs:*'
    `, []);
    const byId = new Map<string, JobDetail>();
    for (const row of rows) {
      const parsed = JobDetailSchema.safeParse(JSON.parse(row.payload));
      if (!parsed.success) continue;
      const job = parsed.data;
      const old = byId.get(job.id);
      if (!old || old.version < job.version) byId.set(job.id, job);
    }
    const sites = await savedLocations(db);
    return [...byId.values()].filter(job =>
      (scope === 'anyone' && user.role !== 'tech') || job.assigned_to === user.id || (!job.assigned_to && user.role === 'tech'),
    ).map(job => job.asset ? { ...job, asset: currentUnit(job.asset, sites) } : job);
  });
}

export function matchesVisit(job: JobListItem, detail: JobDetail | undefined, term: string): boolean {
  const unit = job.pendingAsset ?? (detail?.asset?.id === job.asset_id ? detail?.asset : null);
  return [job.reported_fault, job.external_ref, job.draftSite, job.draftAddress,
    unit?.site_name, unit?.site_address, equipmentName(unit), unit?.serial]
    .some(value => value?.toLowerCase().includes(term));
}

export function visitResults(query: string, remote: Job[] | undefined, saved: JobDetail[], rows: OutboxRow[], sites: Record<string, SiteChoice>) {
  const term = query.trim().toLowerCase();
  if (!term) return [];
  const details = new Map(saved.map(job => [job.id, job]));
  const online = new Set(remote?.map(job => job.id));
  const jobs = remote ? [...remote, ...saved.filter(job => !online.has(job.id))] : saved;
  const results: JobListItem[] = [];
  for (const item of mergeJobs(jobs, rows)) {
    const detail = details.get(item.id);
    const site = !item.asset_id && !item.pendingAsset ? sites[item.id] : undefined;
    const job = { ...item, draftSite: site?.name, draftAddress: site?.address };
    if (!online.has(job.id)) {
      if (remote && !job.local && !job.pendingAsset && !site) continue;
      if (!matchesVisit(job, detail, term)) continue;
    }
    if (detail && hasPendingClose(detail, rows)) job.pending = 'close';
    if (detail && hasPendingAbandon(detail, rows)) job.pending = 'abandon';
    results.push(job);
  }
  return results;
}
