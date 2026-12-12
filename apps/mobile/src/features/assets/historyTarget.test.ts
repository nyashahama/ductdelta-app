import { AssetHistoryItemSchema } from '@/api/schemas';

import { historyTarget } from './historyTarget';

const closed = {
  job_id: 'visit', status: 'closed' as const, reported_fault: 'Compressor stopped', opened_at: '2026-12-09T08:00:00Z',
  fix_record_id: 'repair', can_open_job: true,
};

it('opens a permitted repair in one tap, even for a technician who can no longer open the job', () => {
  const allowed = AssetHistoryItemSchema.parse({ ...closed, can_open_job: false });
  expect(historyTarget(allowed)).toEqual({ kind: 'report', id: 'repair' });
  expect(historyTarget(closed)).toEqual({ kind: 'report', id: 'repair' });
  expect(historyTarget({ ...closed, status: 'in_progress' })).toEqual({ kind: 'job', id: 'visit' });
});

it('leaves shared summaries readable without offering an unavailable destination', () => {
  expect(historyTarget({ ...closed, fix_record_id: undefined, can_open_job: false })).toBeNull();
  expect(historyTarget({ ...closed, fix_record_id: null, can_open_job: true })).toEqual({ kind: 'job', id: 'visit' });
});

it('offers only the matching downloads when the network is unavailable', () => {
  const local = { jobs: new Set<string>(), reports: new Map([['repair', 'other']]) };
  expect(historyTarget(closed, local)).toBeNull();
  local.jobs.add('visit');
  expect(historyTarget(closed, local)).toEqual({ kind: 'job', id: 'visit' });
  expect(historyTarget({ ...closed, can_open_job: false }, local)).toBeNull();
  local.reports.set('repair', 'visit');
  expect(historyTarget(closed, local)).toEqual({ kind: 'report', id: 'repair' });
});
