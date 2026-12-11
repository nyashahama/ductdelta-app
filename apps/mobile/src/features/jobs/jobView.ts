import { ApiError } from '@/api/errors';
import type { Asset, JobDetail } from '@/api/schemas';
import { parseBody, type OutboxRow } from '@/offline/outbox';

export function hasPendingClose(job: JobDetail, rows: OutboxRow[]) {
  const session = job.session;
  return rows.some(row => row.status !== 'needs_attention' && row.method === 'POST' &&
    (row.path === `/v1/jobs/${job.id}/close` ||
      (session?.job_id === job.id && row.path === `/v1/sessions/${session.id}/close`)));
}

export type PendingAsset = Pick<Asset, 'id' | 'manufacturer_text' | 'model_text'> & Partial<Asset> & { pending: true };

export type JobView = {
  job: JobDetail;
  /** The server has not confirmed this job yet. */
  local: boolean;
  /** A unit chosen on this phone that is still waiting to send. */
  pendingAsset: PendingAsset | null;
  /** A close-out saved on this phone that is still waiting to send. */
  pendingClose: boolean;
  /** A cancellation waiting to send. A refused one shows under Needs attention instead. */
  pendingCancel: boolean;
  offlineCopy: string | null;
};

/**
 * Lays changes still in the outbox over the server's copy of a job, so the
 * screen shows what the technician did even before it syncs.
 */
export function jobView(id: string, server: (JobDetail & { _offline?: { savedAt: string } }) | undefined, error: unknown, rows: OutboxRow[]): JobView | null {
  const creation = rows.find((r) => r.method === 'POST' && r.path === '/v1/jobs' && r.resource_id === id);
  let job: JobDetail | null = server ?? null;
  const missing = error instanceof ApiError && error.status === 404;
  if (!job && creation && (missing || !server)) {
    const body = parseBody(creation);
    job = {
      id,
      asset_id: (body.asset_id as string | undefined) ?? null,
      reported_fault: (body.reported_fault as string | undefined) ?? null,
      status: 'open',
      opened_at: creation.created_at,
      version: 1,
      asset: null,
      session: null,
    };
  }
  if (!job) {
    return null;
  }

  let pendingAsset: PendingAsset | null = null;
  const assign = [...rows].reverse().find((r) => r.method === 'PATCH' && r.path === `/v1/jobs/${id}` && typeof parseBody(r).asset_id === 'string');
  if (assign) {
    const assetId = parseBody(assign).asset_id as string;
    if (job.asset_id !== assetId) {
      const created = rows.find((r) => r.method === 'POST' && r.path === '/v1/assets' && r.resource_id === assetId);
      const body = created ? parseBody(created) : {};
      pendingAsset = {
        id: assetId,
        manufacturer_text: (body.manufacturer_text as string | undefined) ?? 'Unit',
        model_text: (body.model_text as string | undefined) ?? '',
        serial: (body.serial as string | undefined) ?? null,
        refrigerant: (body.refrigerant as string | undefined) ?? null,
        voltage: (body.voltage as string | undefined) ?? null,
        pending: true,
      };
    }
  }
  const pendingClose = hasPendingClose(job, rows);
  const pendingCancel = rows.some((r) => r.method === 'POST' && r.path === `/v1/jobs/${id}/cancel` && r.status !== 'needs_attention');
  return { job, local: !server, pendingAsset, pendingClose, pendingCancel, offlineCopy: server?._offline?.savedAt ?? null };
}
