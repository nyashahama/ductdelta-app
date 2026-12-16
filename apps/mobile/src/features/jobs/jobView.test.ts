import { ApiError } from '@/api/errors';
import type { JobDetail } from '@/api/schemas';
import type { OutboxRow } from '@/offline/outbox';

import { jobActions, jobDiagnosis, jobView, sessionRestriction } from './jobView';
import { localJobs, mergeJobs } from './queuedJobs';

const jobId = '0190a6e4-0000-7000-8000-000000000001';
const assetId = '0190a6e4-0000-7000-8000-000000000002';

function row(seq: number, method: 'POST' | 'PATCH', path: string, body: Record<string, unknown>, resourceId = jobId, status: OutboxRow['status'] = 'pending'): OutboxRow {
  return {
    seq,
    id: `0190a6e4-0000-7000-8000-0000000001${String(seq).padStart(2, '0')}`,
    resource_id: resourceId,
    method,
    path,
    if_match: null,
    idempotency_key: null,
    body_json: JSON.stringify(body),
    status,
    attempts: 0,
    last_status_code: null,
    last_error: null,
    server_current: null,
    created_at: '2026-12-11T09:00:00Z',
  };
}

const server: JobDetail = {
  id: jobId,
  status: 'open',
  opened_at: '2026-12-11T08:00:00Z',
  version: 3,
  reported_fault: 'Not cooling',
  asset: null,
  session: null,
};

it('offers the saved nameplate for review only on the matching unassigned job', () => {
  const plate = { ...row(1, 'POST', '/v1/assets', {
    id: assetId, site_id: 'site', manufacturer_text: 'Aurora', model_text: 'AC20', serial: null, nameplate_photo_key: 'local://plate',
  }, jobId, 'needs_attention'),
    last_status_code: 404, last_error: 'upload_not_found: Upload missing' };
  const link = { ...row(2, 'PATCH', '/v1/jobs/' + jobId, { asset_id: assetId }, jobId, 'needs_attention'),
    last_status_code: 424, if_match: '"3"' };
  const selected = (change: OutboxRow, assignment: OutboxRow, job: JobDetail = server) =>
    jobView(jobId, job, [change, assignment])?.refusedNameplate;
  expect(selected(plate, link)).toBe(plate.id);
  expect(selected({ ...plate, last_status_code: 410, last_error: 'file_missing: No file' }, link)).toBe(plate.id);
  expect(selected(plate, { ...link, resource_id: 'other' })).toBeUndefined();
  expect(selected(plate, { ...link, body_json: '{"asset_id":"other"}' })).toBeUndefined();
  expect(selected(plate, { ...link, if_match: '"2"' })).toBeUndefined();
  expect(selected(plate, link, { ...server, asset_id: 'confirmed' })).toBeUndefined();
  expect(selected({ ...plate, last_error: 'not_found: No access' }, link)).toBeUndefined();
  expect(selected({ ...plate, status: 'pending' }, link)).toBeUndefined();
});

describe('jobDiagnosis', () => {
  const session = { id: 's', job_id: jobId, status: 'active' as const, step_count: 2, created_at: server.opened_at };
  const job = { id: jobId, session };
  const event = { id: 'e6', seq: 6, kind: 'step_card' as const, actor: 'brain' as const, created_at: server.opened_at, payload: {
    v: 1, for_seq: 5, step_number: 3, validation: { evidence_reviewed: true },
    card: { kind: 'conclude', title: 'Inspect filter', instruction: 'Check filter', safety: [], citations: [{ source: 'page', id: 'p1', claim: 'Filter inspection', verified: true }], hypotheses: [],
      conclusion: { cause: 'Blocked filter', action: 'Replace filter', confidence: 0.8 } },
  } };
  const detail = { ...session, events: [event] };

  it('counts and opens a streamed conclusion even when both saved summaries predate it', () => {
    expect(jobDiagnosis(job, detail, [])).toMatchObject({ status: 'concluded', step_count: 3 });
    expect(session).toMatchObject({ status: 'active', step_count: 2 });
  });

  it('honors a local decision for this conclusion until it is refused', () => {
    const decision = row(1, 'POST', '/v1/sessions/s/conclusion', { event_id: 'decision', card_seq: 6, decision: 'accept' }, 's');
    expect(jobDiagnosis(job, detail, [decision])?.accepted).toBe(true);
    expect(jobDiagnosis(job, detail, [{ ...decision, status: 'needs_attention' }])?.accepted).toBe(false);
  });

  it('reopens a corrected diagnosis and ignores a refused edit', () => {
    const change = row(2, 'POST', '/v1/sessions/s/events', { id: 'change', kind: 'correction',
      payload: { v: 1, corrects_seq: 5, replacement: { text: 'Filter clear' } } }, 's');
    const concluded = { ...job, session: { ...session, status: 'concluded' as const, step_count: 3 } };
    expect(jobDiagnosis(concluded, detail, [change])?.status).toBe('active');
    expect(jobDiagnosis(concluded, detail, [{ ...change, status: 'needs_attention' }])?.status).toBe('concluded');
  });

  it('leaves a later step, another visit and a closed session alone', () => {
    const later = { ...session, step_count: 4 };
    const closed = { ...session, status: 'closed' as const };
    expect(jobDiagnosis(job, undefined, [])).toEqual(session);
    expect(jobDiagnosis(job, { ...detail, id: 'replaced' }, [])).toEqual(session);
    expect(jobDiagnosis(job, { ...detail, job_id: 'another' }, [])).toEqual(session);
    expect(jobDiagnosis({ ...job, session: later }, detail, [])).toEqual(later);
    expect(jobDiagnosis({ ...job, session: closed }, detail, [])).toEqual(closed);
    expect(jobDiagnosis(job, { ...detail, status: 'abandoned' }, [])?.status).toBe('abandoned');
    expect(jobDiagnosis({ id: 'another', session }, detail, [])).toBeNull();
  });
});

describe('jobView', () => {
  it('shows a job created on this phone before the server knows it', () => {
    const rows = [row(1, 'POST', '/v1/jobs', { id: jobId, reported_fault: 'No heat' })];
    const view = jobView(jobId, undefined, rows);
    expect(view?.local).toBe(true);
    expect(view?.job).toMatchObject({ id: jobId, status: 'open', reported_fault: 'No heat', version: 1 });
  });

  it('returns nothing for an unknown job', () => {
    expect(jobView(jobId, undefined, [])).toBeNull();
  });

  it('lays a queued unit over the server copy', () => {
    const rows = [
      row(1, 'POST', '/v1/assets', { id: assetId, manufacturer_text: 'Carrier', model_text: '48TC', serial: 'X1' }, assetId),
      row(2, 'PATCH', `/v1/jobs/${jobId}`, { asset_id: assetId }),
    ];
    const view = jobView(jobId, server, rows);
    expect(view?.local).toBe(false);
    expect(view?.pendingAsset).toMatchObject({ id: assetId, manufacturer_text: 'Carrier', model_text: '48TC', serial: 'X1', pending: true });
  });

  it('drops the overlay once the server has the unit', () => {
    const rows = [row(2, 'PATCH', `/v1/jobs/${jobId}`, { asset_id: assetId })];
    const view = jobView(jobId, { ...server, asset_id: assetId }, rows);
    expect(view?.pendingAsset).toBeNull();
  });

  it('notices a queued close-out', () => {
    const view = jobView(jobId, server, [row(1, 'POST', `/v1/jobs/${jobId}/close`, { fix_record: {} })]);
    expect(view?.pendingClose).toBe(true);
  });

  it('recognizes only a pending close for this job’s session', () => {
    const job: JobDetail = { ...server, status: 'in_progress',
      session: { id: 's1', job_id: jobId, created_at: server.opened_at, status: 'active' } };
    const close = row(1, 'POST', '/v1/sessions/s1/close', {}, 's1');
    expect(jobView(jobId, job, [close])?.pendingClose).toBe(true);
    expect(jobView(jobId, server, [close])?.pendingClose).toBe(false);
    expect(jobView(jobId, job, [{ ...close, status: 'needs_attention' }])?.pendingClose).toBe(false);
  });

  it('surfaces refused manual and guided reports on the correct job without blocking the visit', () => {
    const manual = row(1, 'POST', `/v1/jobs/${jobId}/close`, {}, jobId, 'needs_attention');
    const guided = row(2, 'POST', '/v1/sessions/s/close', {}, 's', 'needs_attention');
    const active: JobDetail = { ...server, status: 'in_progress',
      session: { id: 's', job_id: jobId, created_at: server.opened_at, status: 'active' } };
    expect(jobView(jobId, server, [manual])?.refusedReport).toBe(manual.id);
    expect(jobView(jobId, active, [guided])?.refusedReport).toBe(guided.id);
    expect(jobView(jobId, server, [guided])?.refusedReport).toBeUndefined();
    expect(jobView(jobId, active, [{ ...guided, status: 'pending' }])?.refusedReport).toBeUndefined();
    expect(jobActions(jobView(jobId, active, [guided])!, { role: 'tech', id: 't' }).open).toBe(true);
  });

  it('shows only local evidence for a refused creation that has no server record', () => {
    const missing = new ApiError(404, null);
    const create = row(1, 'POST', '/v1/jobs', { id: jobId, reported_fault: 'My unsent job' }, jobId, 'needs_attention');
    const view = jobView(jobId, server, [create], missing);
    expect(view?.rejectedChange).toBe(create.id);
    expect(view?.job.reported_fault).toBe('My unsent job');
    expect(jobView(jobId, server, [], missing)).toBeNull();
    expect(jobView(jobId, server, [], new ApiError(403, null))).toBeNull();
    expect(jobView(jobId, server, [create], new ApiError(403, null))).toBeNull();
  });

  it('notices a queued cancellation until the server refuses it', () => {
    const cancel = (status: OutboxRow['status']) => [row(1, 'POST', `/v1/jobs/${jobId}/cancel`, {}, jobId, status)];
    expect(jobView(jobId, server, cancel('pending'))?.pendingCancel).toBe(true);
    expect(jobView(jobId, server, cancel('needs_attention'))?.pendingCancel).toBe(false);
    expect(jobView(jobId, server, [])?.pendingCancel).toBe(false);
  });

  it.each([409, 412, 422])('links the right refused cancellation after a %i', status => {
    const other = row(1, 'POST', '/v1/jobs/other/cancel', {}, 'other', 'needs_attention');
    const mine = { ...row(2, 'POST', `/v1/jobs/${jobId}/cancel`, {}, jobId, 'needs_attention'), last_status_code: status };
    const rejected = jobView(jobId, server, [other, mine]);
    expect(rejected?.refusedCancellation).toEqual({ id: mine.id, changed: status !== 422 });
    expect(rejected?.pendingCancel).toBe(false);
    expect(jobView(jobId, server, [other])?.refusedCancellation).toBeUndefined();
  });

  it('flags the saved copy it is showing', () => {
    const view = jobView(jobId, { ...server, _offline: { savedAt: '2026-12-11T07:00:00Z' } } as JobDetail, []);
    expect(view?.offlineCopy).toBe('2026-12-11T07:00:00Z');
  });
});

describe('localJobs', () => {
  it('lists unsent jobs and marks rejected ones', () => {
    const rows = [
      row(1, 'POST', '/v1/jobs', { id: jobId, reported_fault: 'Noisy' }),
      row(2, 'POST', '/v1/jobs', { id: assetId }, assetId, 'needs_attention'),
      row(3, 'PATCH', `/v1/jobs/${jobId}`, { asset_id: assetId }),
    ];
    expect(localJobs(rows).map((j) => [j.id, j.reported_fault, j.local])).toEqual([
      [jobId, 'Noisy', 'waiting'],
      [assetId, null, 'rejected'],
    ]);
  });
});

describe('mergeJobs', () => {
  it('puts unsent jobs first and marks queued cancellations and close-outs', () => {
    const other = { ...server, id: assetId };
    const rows = [
      row(1, 'POST', '/v1/jobs', { id: '0190a6e4-0000-7000-8000-000000000009' }, '0190a6e4-0000-7000-8000-000000000009'),
      row(2, 'POST', `/v1/jobs/${jobId}/cancel`, {}),
      row(3, 'POST', `/v1/jobs/${assetId}/close`, { fix_record: {} }, assetId),
    ];
    expect(mergeJobs([server, other], rows).map((j) => [j.id, j.local, j.pending])).toEqual([
      ['0190a6e4-0000-7000-8000-000000000009', 'waiting', undefined],
      [jobId, undefined, 'cancel'],
      [assetId, undefined, 'close'],
    ]);
  });

  it('leaves a refused cancellation to Needs attention', () => {
    const rows = [row(1, 'POST', `/v1/jobs/${jobId}/cancel`, {}, jobId, 'needs_attention')];
    expect(mergeJobs([server], rows)[0]?.pending).toBeUndefined();
  });
});

it('keeps the last confirmed unit usable when an offline reassignment was rejected', () => {
  const old = { ...server, asset_id: 'confirmed' };
  const rejected = row(1, 'PATCH', `/v1/jobs/${jobId}`, { asset_id: assetId }, jobId, 'needs_attention');
  expect(jobView(jobId, old, [rejected])?.pendingAsset).toBeNull();
});

it('shows a local job as closing until replay confirms it', () => {
  const create = row(1, 'POST', '/v1/jobs', { id: jobId });
  const close = row(2, 'POST', `/v1/jobs/${jobId}/close`, { fix_record: {} });
  expect(mergeJobs([], [create, close])).toMatchObject([{ id: jobId, pending: 'close', local: 'waiting' }]);
});

it('never offers a rejected job as an ordinary local job', () => {
  const create = row(1, 'POST', '/v1/jobs', { id: jobId }, jobId, 'needs_attention');
  expect(jobView(jobId, undefined, [create])).toMatchObject({ rejectedChange: create.id, local: true });
});

describe('jobActions', () => {
  const self = { id: 'me', role: 'lead' as const };
  const assigned = { ...server, status: 'in_progress' as const, assigned_to: self.id, asset_id: assetId };
  const session = { id: 's1', job_id: jobId, status: 'active' as const, created_at: server.opened_at };
  const actionsFor = (job: JobDetail, rows: OutboxRow[] = []) => jobActions(jobView(jobId, job, rows)!, self);

  it('keeps work open but requires review before another cancellation for the same job', () => {
    const job = { ...server, assigned_to: self.id, version: 2 };
    const refused = row(1, 'POST', `/v1/jobs/${jobId}/cancel`, {}, jobId, 'needs_attention');
    expect(actionsFor(job, [refused])).toMatchObject({ open: true, identify: true, cancel: false });
    expect(actionsFor(job, [{ ...refused, path: '/v1/jobs/other/cancel', resource_id: 'other' }]).cancel).toBe(true);
    expect(actionsFor(job).cancel).toBe(true);
  });

  it('can queue one cancellation for a new unsent visit, including while its first receipt is on the way', () => {
    const created = row(1, 'POST', '/v1/jobs', { id: jobId });
    const queued = row(2, 'POST', `/v1/jobs/${jobId}/cancel`, {});
    const local = (rows: OutboxRow[]) => jobActions(jobView(jobId, undefined, rows)!, self);
    expect(local([created]).cancel).toBe(true);
    expect(local([{ ...created, status: 'syncing' }]).cancel).toBe(true);
    expect(local([created, queued])).toMatchObject({ cancel: false, identify: false, close: false });
    expect(local([{ ...created, status: 'needs_attention' }]).cancel).toBe(false);
    expect(local([created, row(2, 'PATCH', `/v1/jobs/${jobId}`, { asset_id: assetId })]).cancel).toBe(false);
  });

  it('keeps another technician’s diagnosis and close-out out of the team viewer', () => {
    expect(actionsFor({ ...assigned, assigned_to: 'other', session })).toMatchObject({ mine: false, open: false, start: false, close: false, identify: false });
    expect(actionsFor({ ...assigned, session })).toMatchObject({ mine: true, open: true, start: false, close: false, identify: false });
  });

  it('keeps an offline abandonment out of resumable work until replay', () => {
    const ending = row(1, 'POST', '/v1/sessions/s1/abandon', {}, 's1');
    const job = { ...assigned, session };
    expect(jobView(jobId, job, [ending])).toMatchObject({ pendingAbandon: true, pendingClose: false });
    expect(actionsFor(job, [ending])).toMatchObject({ open: false, close: false, start: false });
    expect(actionsFor(job, [{ ...ending, status: 'needs_attention' }]).open).toBe(true);
    expect(actionsFor(job, [{ ...ending, path: '/v1/sessions/s2/abandon' }]).open).toBe(true);
  });

  it('checks an active diagnosis and its close screen even from a direct link', () => {
    const current = { ...assigned, session };
    expect(sessionRestriction(current, session, self, [])).toBeNull();
    expect(sessionRestriction(current, session, { ...self, id: 'other' }, [])).toBe('assigned');
    expect(sessionRestriction({ ...current, status: 'closed' }, session, self, [])).toBe('ended');
    expect(sessionRestriction(current, { ...session, status: 'abandoned' }, self, [])).toBe('ended');
    expect(sessionRestriction(current, { ...session, id: 's0' }, self, [])).toBe('replaced');
    for (const verb of ['close', 'abandon']) {
      const change = row(1, 'POST', `/v1/sessions/s1/${verb}`, {}, 's1');
      expect(sessionRestriction(current, session, self, [change])).toBe('pending');
      expect(sessionRestriction({ ...current, session: null }, session, self, [change])).toBe('pending');
      expect(sessionRestriction(current, session, self, [{ ...change, status: 'needs_attention' }])).toBeNull();
    }
  });

  it('allows linking after abandonment, but protects confirmed repairs when reopened', () => {
    expect(actionsFor({ ...assigned, session: { ...session, status: 'abandoned' } })).toMatchObject({ start: true, identify: true, cancel: false, close: true });
    expect(actionsFor({ ...assigned, fix_record_id: 'fix' })).toMatchObject({ start: true, identify: false, cancel: false });
  });

  it('prevents conflicting changes while linking, closing or cancelling', () => {
    const patch = row(1, 'PATCH', `/v1/jobs/${jobId}`, { asset_id: 'new' });
    expect(actionsFor(assigned, [patch])).toMatchObject({ start: false, identify: false, cancel: false, close: false });
    for (const action of ['close', 'cancel']) {
      expect(actionsFor(assigned, [row(1, 'POST', `/v1/jobs/${jobId}/${action}`, {})])).toMatchObject({ open: false, start: false, identify: false, close: false, cancel: false });
    }
  });
});

it('shows the same queued equipment on Day and in the job, including during an offline close', () => {
  const unit = { id: assetId, manufacturer_text: 'Aurora', model_text: 'AR-48TC', serial: 'X1' };
  const rows = [
    row(1, 'POST', '/v1/assets', unit, jobId),
    row(2, 'PATCH', `/v1/jobs/${jobId}`, { asset_id: assetId }),
    row(3, 'POST', `/v1/jobs/${jobId}/close`, { fix_record: {} }),
  ];
  const pending = jobView(jobId, server, rows)?.pendingAsset;
  expect(pending).toMatchObject(unit);
  expect(mergeJobs([server], rows)[0]).toMatchObject({ pending: 'close', pendingAsset: pending });
  const refused = rows.map(r => ({ ...r, status: 'needs_attention' as const }));
  expect(mergeJobs([server], refused)[0]?.pendingAsset).toBeFalsy();
});

it('uses the selected unit preview only while the matching selection is waiting', () => {
  const unit = { id: assetId, manufacturer_text: 'Aurora', model_text: 'AR-48TC', site_name: 'Maple Street Bakery' };
  const link = { ...row(1, 'PATCH', `/v1/jobs/${jobId}`, { asset_id: assetId }), unit_preview_json: JSON.stringify(unit) };
  expect(mergeJobs([server], [link])[0]?.pendingAsset).toMatchObject(unit);
  expect(jobView(jobId, server, [link])?.pendingAsset).toMatchObject(unit);
  const other = { ...link, body_json: JSON.stringify({ asset_id: 'different' }) };
  expect(jobView(jobId, server, [other])?.pendingAsset?.site_name).toBeUndefined();
  expect(mergeJobs([{ ...server, asset_id: assetId }], [link])[0]?.pendingAsset).toBeFalsy();
});
