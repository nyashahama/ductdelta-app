import { ApiError } from '@/api/errors';
import type { JobDetail } from '@/api/schemas';
import type { OutboxRow } from '@/offline/outbox';

import { jobView } from './jobView';
import { localJobs, mergeJobs } from './queries';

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

describe('jobView', () => {
  it('shows a job created on this phone before the server knows it', () => {
    const rows = [row(1, 'POST', '/v1/jobs', { id: jobId, reported_fault: 'No heat' })];
    const view = jobView(jobId, undefined, new ApiError(404, { code: 'not_found' }), rows);
    expect(view?.local).toBe(true);
    expect(view?.job).toMatchObject({ id: jobId, status: 'open', reported_fault: 'No heat', version: 1 });
  });

  it('returns nothing for an unknown job', () => {
    expect(jobView(jobId, undefined, new ApiError(404, { code: 'not_found' }), [])).toBeNull();
  });

  it('lays a queued unit over the server copy', () => {
    const rows = [
      row(1, 'POST', '/v1/assets', { id: assetId, manufacturer_text: 'Carrier', model_text: '48TC', serial: 'X1' }, assetId),
      row(2, 'PATCH', `/v1/jobs/${jobId}`, { asset_id: assetId }),
    ];
    const view = jobView(jobId, server, null, rows);
    expect(view?.local).toBe(false);
    expect(view?.pendingAsset).toMatchObject({ id: assetId, manufacturer_text: 'Carrier', model_text: '48TC', serial: 'X1', pending: true });
  });

  it('drops the overlay once the server has the unit', () => {
    const rows = [row(2, 'PATCH', `/v1/jobs/${jobId}`, { asset_id: assetId })];
    const view = jobView(jobId, { ...server, asset_id: assetId }, null, rows);
    expect(view?.pendingAsset).toBeNull();
  });

  it('notices a queued close-out', () => {
    const view = jobView(jobId, server, null, [row(1, 'POST', `/v1/jobs/${jobId}/close`, { fix_record: {} })]);
    expect(view?.pendingClose).toBe(true);
  });

  it('recognizes only a pending close for this job’s session', () => {
    const job: JobDetail = { ...server, status: 'in_progress',
      session: { id: 's1', job_id: jobId, created_at: server.opened_at, status: 'active' } };
    const close = row(1, 'POST', '/v1/sessions/s1/close', {}, 's1');
    expect(jobView(jobId, job, null, [close])?.pendingClose).toBe(true);
    expect(jobView(jobId, server, null, [close])?.pendingClose).toBe(false);
    expect(jobView(jobId, job, null, [{ ...close, status: 'needs_attention' }])?.pendingClose).toBe(false);
  });

  it('notices a queued cancellation until the server refuses it', () => {
    const cancel = (status: OutboxRow['status']) => [row(1, 'POST', `/v1/jobs/${jobId}/cancel`, {}, jobId, status)];
    expect(jobView(jobId, server, null, cancel('pending'))?.pendingCancel).toBe(true);
    expect(jobView(jobId, server, null, cancel('needs_attention'))?.pendingCancel).toBe(false);
    expect(jobView(jobId, server, null, [])?.pendingCancel).toBe(false);
  });

  it('flags the saved copy it is showing', () => {
    const view = jobView(jobId, { ...server, _offline: { savedAt: '2026-12-11T07:00:00Z' } } as JobDetail, null, []);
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
