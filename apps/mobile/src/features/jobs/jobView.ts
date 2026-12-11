import type { Asset, JobDetail, User } from '@/api/schemas';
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
  rejectedChange?: string;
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
export function jobView(id: string, server: (JobDetail & { _offline?: { savedAt: string } }) | undefined, rows: OutboxRow[]): JobView | null {
  const creation = rows.find((r) => r.method === 'POST' && r.path === '/v1/jobs' && r.resource_id === id);
  let job: JobDetail | null = server ?? null;
  if (!job && creation) {
    const body = parseBody(creation);
    job = {
      id,
      assigned_to: (body.assigned_to as string | undefined) ?? null,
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
  const assign = [...rows].reverse().find((r) => r.status !== 'needs_attention' && r.method === 'PATCH' && r.path === `/v1/jobs/${id}` && typeof parseBody(r).asset_id === 'string');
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
  const rejectedChange = !server && creation?.status === 'needs_attention' ? creation.id : undefined;
  return { job, local: !server, rejectedChange, pendingAsset, pendingClose, pendingCancel, offlineCopy: server?._offline?.savedAt ?? null };
}

/** The team list includes jobs whose diagnosis and close-out belong to someone else. */
export function jobActions(view: JobView, user: Pick<User, 'id' | 'role'>) {
  const { job, local, pendingAsset } = view;
  const mine = job.assigned_to ? job.assigned_to === user.id : local || user.role === 'tech';
  const open = mine && !view.rejectedChange && !view.pendingClose && !view.pendingCancel &&
    (job.status === 'open' || job.status === 'in_progress');
  const diagnosing = job.session?.status === 'active' || job.session?.status === 'concluded';
  const available = open && !diagnosing;
  const replacing = !!job.asset_id && !!pendingAsset;
  const hasRepair = !!job.fix_record_id || !!job.fix_record_ids?.length;
  return {
    mine,
    open,
    start: available && !!job.asset_id && !pendingAsset && !local,
    // A failed reassignment must never attach a repair to the previous unit.
    close: available && !replacing && (!!job.asset_id || !!pendingAsset),
    identify: available && !pendingAsset && !hasRepair && (!job.session || job.session.status === 'abandoned'),
    cancel: available && !pendingAsset && !local && job.status === 'open' && !job.session && !hasRepair,
  };
}
