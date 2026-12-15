import type { Job, JobDetail } from '@/api/schemas';
import { parseBody, type OutboxRow } from '@/offline/outbox';

import { pendingUnits, type PendingAsset } from './jobView';

export type JobListItem = JobDetail & {
  local?: 'waiting' | 'rejected';
  pendingAsset?: PendingAsset;
  draftSite?: string;
  draftAddress?: string | null;
  hasRepairDraft?: boolean;
  refusedReport?: string;
  /** A cancellation or close-out saved on this phone, still waiting to send. */
  pending?: 'cancel' | 'close' | 'abandon';
};

/** Jobs created on this phone that the server has not confirmed yet. */
export function localJobs(rows: OutboxRow[]): JobListItem[] {
  return rows
    .filter((r) => r.method === 'POST' && r.path === '/v1/jobs')
    .map((r) => {
      const body = parseBody(r);
      return {
        id: String(body.id ?? r.resource_id),
        asset_id: (body.asset_id as string | undefined) ?? null,
        assigned_to: (body.assigned_to as string | undefined) ?? null,
        reported_fault: (body.reported_fault as string | undefined) ?? null,
        status: 'open' as const,
        opened_at: r.created_at,
        version: 1,
        local: r.status === 'needs_attention' ? ('rejected' as const) : ('waiting' as const),
      };
    });
}

/** Unsent jobs first, then the server's, with queued endings laid over them. */
export function mergeJobs(server: Job[] | undefined, rows: OutboxRow[]): JobListItem[] {
  const known = new Set((server ?? []).map((j) => j.id));
  const units = pendingUnits(rows);
  const pending = new Map<string, 'cancel' | 'close'>();
  for (const row of rows) {
    const ending = /^\/v1\/jobs\/([^/]+)\/(cancel|close)$/.exec(row.path);
    if (row.method === 'POST' && ending && row.status !== 'needs_attention') {
      pending.set(ending[1] ?? '', ending[2] as 'cancel' | 'close');
    }
  }
  return [...localJobs(rows).filter((j) => !known.has(j.id)), ...(server ?? [])]
    .map(j => {
      const selection = units.get(j.id);
      const job = selection && selection.id !== j.asset_id ? { ...j, pendingAsset: selection } : j;
      return pending.has(j.id) ? { ...job, pending: pending.get(j.id) } : job;
    });
}
