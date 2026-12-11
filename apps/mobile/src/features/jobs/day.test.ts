import type { JobDetail } from '@/api/schemas';

import { workday, resumeTarget, distinctJobs } from './day';

const visit: JobDetail = {
  id: 'visit', status: 'in_progress', version: 1, opened_at: '2026-12-11T06:00:00Z',
  session: { id: 'step', job_id: 'visit', status: 'active', created_at: '2026-12-11T06:01:00Z' },
};
const closed: JobDetail = { ...visit, id: 'done', status: 'closed', closed_at: '2026-12-11T08:00:00Z', fix_record_id: 'report' };

it('keeps the active assignment first and shows completed work newest first', () => {
  const list = workday([closed, { ...visit, id: 'new', status: 'open' }, visit,
    { ...closed, id: 'later', closed_at: '2026-12-11T09:00:00Z' }]);
  expect(list.upcoming.map(job => job.id)).toEqual(['visit', 'new']);
  expect(list.history.map(job => job.id)).toEqual(['later', 'done']);
});

it('never resumes a job after local close, cancellation, or stale session details', () => {
  expect(resumeTarget(visit, visit)).toEqual({ kind: 'session', id: 'step' });
  expect(resumeTarget({ ...visit, pending: 'close' }, visit)).toBeNull();
  expect(resumeTarget({ ...visit, pending: 'cancel' }, visit)).toBeNull();
  expect(resumeTarget(closed, visit)).toBeNull();
  expect(resumeTarget(closed, closed)).toEqual({ kind: 'report', id: 'report' });
  expect(resumeTarget({ ...closed, status: 'cancelled' }, closed)).toBeNull();
});

it('shows each job once when the server order changes between pages', () => {
  expect(distinctJobs([{ items: [closed, visit] }, { items: [visit, { ...closed, id: 'past' }] }])
    .map(job => job.id)).toEqual(['done', 'visit', 'past']);
});
