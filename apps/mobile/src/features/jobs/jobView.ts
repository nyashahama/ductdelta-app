import { ApiError, recordUnavailable } from '@/api/errors';
import type { JobDetail, Session, SessionWithEvents, User } from '@/api/schemas';
import { jobRepairContext } from '@/features/fix/repairDraftStore';
import { queuedEvents } from '@/features/session/events';
import { deriveSession } from '@/features/session/model';
import { jobText } from '@/messages';
import { refusedNameplate } from '@/offline/duplicateUnit';
import { parseBody, UnitPreviewSchema, type OutboxRow, type UnitPreview } from '@/offline/outbox';
import { refusedCheck } from '@/offline/repairCheck';

type Visit = Pick<JobDetail, 'id' | 'session'>;

// The event stream can reach the phone before either saved summary updates.
// This projection changes the displayed action only. Job permissions still use the server record.
export function jobDiagnosis(job: Visit, detail: SessionWithEvents | undefined, rows: OutboxRow[]): (Session & { accepted?: boolean }) | null {
  const summary = job.session;
  if (!summary || summary.job_id !== job.id) return null;
  if (!detail || detail.id !== summary.id || detail.job_id !== job.id ||
      summary.status === 'closed' || summary.status === 'abandoned') return summary;
  const { events } = detail;
  const view = deriveSession([...events, ...queuedEvents(rows, summary.id, events)], detail.status);
  const steps = Math.max(summary.step_count ?? 0, detail.step_count ?? 0);
  const latest = view.card?.step_number ?? 0;
  if (view.position !== 'closed' && (!latest || latest < steps)) return summary;
  return { ...summary, status: view.status, accepted: view.accepted, step_count: Math.max(steps, latest) };
}

function closesVisit(job: Visit, row: OutboxRow) {
  return row.method === 'POST' && (row.path === `/v1/jobs/${job.id}/close` ||
    (job.session?.job_id === job.id && row.path === `/v1/sessions/${job.session.id}/close`));
}

export function hasPendingClose(job: Visit, rows: OutboxRow[]) {
  return rows.some(row => row.status !== 'needs_attention' && closesVisit(job, row));
}

export function refusedReport(job: Visit, rows: OutboxRow[]) {
  return rows.find(row => row.status === 'needs_attention' && closesVisit(job, row))?.id;
}

/** Only recover a rejected check for this visit. Older refusals stay in Sync. */
export function reportCorrection(job: JobDetail, rows: OutboxRow[]) {
  if (job.status !== 'open' && job.status !== 'in_progress') return null;
  const visit = job.session;
  const guided = visit?.status === 'active' || visit?.status === 'concluded';
  if (guided && (visit.job_id !== job.id || job.status !== 'in_progress')) return null;
  const path = guided ? `/v1/sessions/${visit.id}/close` : `/v1/jobs/${job.id}/close`;
  for (const row of rows) {
    if (row.path !== path) continue;
    const check = refusedCheck(row);
    if (!check) continue;
    if (!guided) {
      const { body } = check;
      if (!('expected_asset_id' in body && 'expected_fix_count' in body)) continue;
      const context = jobRepairContext(job, job.asset_id ?? null);
      if (body.expected_asset_id !== context.assetId || body.expected_fix_count !== context.fixCount) continue;
    }
    return { pathname: '/sync/attention', params: { change: row.id } } as const;
  }
  return null;
}

export function hasPendingAbandon(job: JobDetail, rows: OutboxRow[]) {
  return job.session?.job_id === job.id && rows.some(row => row.status !== 'needs_attention' &&
    row.method === 'POST' && row.path === `/v1/sessions/${job.session!.id}/abandon`);
}

export type PendingAsset = UnitPreview & { pending: true };

/** Both Day and the job show the last unconfirmed selection, including after a restart. */
export function pendingUnits(rows: OutboxRow[]): Map<string, PendingAsset> {
  const created = new Map<string, UnitPreview>();
  const units = new Map<string, PendingAsset>();
  for (const row of rows) {
    if (row.status === 'needs_attention') continue;
    if (row.method === 'POST' && row.path === '/v1/assets') {
      const unit = UnitPreviewSchema.safeParse(parseBody(row));
      if (unit.success) created.set(unit.data.id, unit.data);
      continue;
    }
    if (row.method !== 'PATCH') continue;
    const job = /^\/v1\/jobs\/([^/]+)$/.exec(row.path)?.[1];
    if (!job) continue;
    const id = parseBody(row).asset_id;
    if (typeof id !== 'string') continue;
    // Upgraded phones may have only the unit creation, without a preview.
    const preview = row.unit_preview_json
      ? UnitPreviewSchema.safeParse(parseBody({ body_json: row.unit_preview_json })) : null;
    const unit = preview?.success && preview.data.id === id ? preview.data : created.get(id);
    units.set(job, { ...(unit ?? { id, manufacturer_text: jobText.selectedUnit, model_text: '' }), pending: true });
  }
  return units;
}

export type JobView = {
  job: JobDetail;
  /** The server has not confirmed this job yet. */
  local: boolean;
  rejectedChange?: string;
  refusedReport?: string;
  refusedNameplate?: string;
  refusedCancellation?: { id: string; changed: boolean };
  /** A unit chosen on this phone that is still waiting to send. */
  pendingAsset: PendingAsset | null;
  /** A close-out saved on this phone that is still waiting to send. */
  pendingClose: boolean;
  /** A cancellation waiting to send. A refused one shows under Needs attention instead. */
  pendingCancel: boolean;
  pendingAbandon: boolean;
  offlineCopy: string | null;
};

/**
 * Lays changes still in the outbox over the server's copy of a job, so the
 * screen shows what the technician did even before it syncs.
 */
export function jobView(id: string, server: (JobDetail & { _offline?: { savedAt: string } }) | undefined, rows: OutboxRow[], error?: unknown): JobView | null {
  const creation = rows.find((r) => r.method === 'POST' && r.path === '/v1/jobs' && r.resource_id === id);
  if (recordUnavailable(error)) {
    // An unsent new job has no server copy. Only show what this phone saved.
    if (!creation || !(error instanceof ApiError) || error.status !== 404) return null;
    server = undefined;
  }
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

  const selection = pendingUnits(rows).get(id);
  const pendingAsset = selection && selection.id !== job.asset_id ? selection : null;
  const plate = !pendingAsset && server && !server.asset_id ? refusedNameplate(id, rows) : null;
  const pendingClose = hasPendingClose(job, rows);
  const pendingAbandon = hasPendingAbandon(job, rows);
  const cancellations = rows.filter(r => r.method === 'POST' && r.path === `/v1/jobs/${id}/cancel`);
  const pendingCancel = cancellations.some(r => r.status !== 'needs_attention');
  const refused = cancellations.find(r => r.status === 'needs_attention');
  const refusedCancellation = refused ? {
    id: refused.id, changed: refused.last_status_code === 409 || refused.last_status_code === 412,
  } : undefined;
  const rejectedChange = !server && creation?.status === 'needs_attention' ? creation.id : undefined;
  return {
    job, local: !server, rejectedChange, refusedReport: refusedReport(job, rows), refusedCancellation,
    refusedNameplate: plate && plate.link.if_match === `"${job.version}"` ? plate.create.id : undefined,
    pendingAsset, pendingClose, pendingCancel, pendingAbandon, offlineCopy: server?._offline?.savedAt ?? null,
  };
}

/** The team list includes jobs whose diagnosis and close-out belong to someone else. */
export function jobActions(view: JobView, user: Pick<User, 'id' | 'role'>) {
  const { job, local, pendingAsset } = view;
  const mine = job.assigned_to ? job.assigned_to === user.id : local || user.role === 'tech';
  const open = mine && !view.rejectedChange && !view.pendingClose && !view.pendingCancel && !view.pendingAbandon &&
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
    cancel: available && !pendingAsset && !view.refusedCancellation && job.status === 'open' && !job.session && !hasRepair,
  };
}

/** A session deep link must not bypass the assignment or a pending end to the visit. */
export function sessionRestriction(job: JobDetail, session: Session, user: Pick<User, 'id' | 'role'>, rows: OutboxRow[]) {
  const view = jobView(job.id, job, rows)!;
  const actions = jobActions(view, user);
  if (!actions.mine) return 'assigned';
  if (session.job_id !== job.id || (job.session && job.session.id !== session.id)) return 'replaced';
  if (view.pendingClose || view.pendingCancel || view.pendingAsset ||
      rows.some(row => row.status !== 'needs_attention' && row.method === 'POST' &&
        (row.path === `/v1/sessions/${session.id}/close` || row.path === `/v1/sessions/${session.id}/abandon`))) return 'pending';
  if (!actions.open || session.status === 'closed' || session.status === 'abandoned' ||
      job.session?.status === 'closed' || job.session?.status === 'abandoned') return 'ended';
  return null;
}
