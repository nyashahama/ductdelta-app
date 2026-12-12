import type { JobDetail } from '@/api/schemas';

import { jobLabel, nextVisit, workday, resumeTarget, distinctJobs } from './day';

const visit: JobDetail = {
  id: 'visit', assigned_to: 'me', status: 'in_progress', version: 1, opened_at: '2026-12-11T06:00:00Z',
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
  expect(resumeTarget(visit, visit, 'me')).toEqual({ kind: 'session', id: 'step' });
  expect(resumeTarget({ ...visit, pending: 'close' }, visit, 'me')).toBeNull();
  expect(resumeTarget({ ...visit, pending: 'cancel' }, visit, 'me')).toBeNull();
  expect(resumeTarget(closed, visit, 'me')).toBeNull();
  expect(resumeTarget(closed, closed, 'me')).toEqual({ kind: 'report', id: 'report' });
  expect(resumeTarget({ ...closed, status: 'cancelled' }, closed, 'me')).toBeNull();
});

it('identifies unfinished repairs until a pending or refused close takes priority', () => {
  const draft = { ...visit, hasRepairDraft: true };
  expect(jobLabel(draft).state).toBe('Repair draft');
  expect(jobLabel({ ...draft, refusedReport: 'change' }).state).toBe('Report needs review');
  expect(jobLabel({ ...draft, pending: 'close' }).state).toBe('Closing · Waiting to send');
  expect(jobLabel({ ...draft, local: 'rejected' }).state).toBe('Not accepted');
});

it('does not say a change is waiting while the phone is already sending it', () => {
  for (const pending of ['abandon', 'close', 'cancel'] as const) {
    const queued = { ...visit, pending };
    expect(jobLabel(queued, visit, true).state).not.toMatch(/Waiting/);
    expect(jobLabel(queued, visit, false).state).toMatch(/Waiting to send/);
  }
  expect(jobLabel({ ...visit, local: 'waiting' }, undefined, true).state).toBe('Saved on this phone');
});

it('names visits from the downloaded unit before opening each detail screen', () => {
  const downloaded = { ...visit, asset: { id: 'asset', site_id: 'site', site_name: 'Orchard',
    manufacturer_text: 'Aurora', model_text: 'A1', has_manuals: false, version: 2 } };
  expect(jobLabel(downloaded).title).toBe('Orchard');
});

it('shows each job once when the server order changes between pages', () => {
  expect(distinctJobs([{ items: [closed, visit] }, { items: [visit, { ...closed, id: 'past' }] }])
    .map(job => job.id)).toEqual(['done', 'visit', 'past']);
});

it('only offers to resume an assigned diagnosis in the team list', () => {
  const teamVisit = { ...visit, assigned_to: 'other' };
  expect(resumeTarget(teamVisit, teamVisit, 'me')).toBeNull();
  expect(resumeTarget(teamVisit, { ...teamVisit, assigned_to: 'me' }, 'me')).toBeNull();
  expect(resumeTarget(teamVisit, teamVisit, 'other')).toEqual({ kind: 'session', id: 'step' });
});

it('promotes the next actionable visit once and never sends someone to a closing or refused job', () => {
  const open = { ...visit, id: 'next', status: 'open' as const, session: null, reported_fault: 'Filter noise' };
  const ending = { ...visit, pending: 'close' as const };
  const refused = { ...open, id: 'bad', local: 'rejected' as const };
  expect(nextVisit([ending, refused])).toBeUndefined();
  expect(nextVisit([ending, refused, open])).toBe(open);
  expect(jobLabel(open)).toMatchObject({ title: 'Filter noise', subtitle: 'Unit not identified' });
  expect(jobLabel({ ...open, draftSite: 'Main office', local: 'waiting' })).toMatchObject({
    title: 'Main office', subtitle: 'Filter noise', state: 'Waiting to send',
  });
  expect(jobLabel({ ...open, reported_fault: null, external_ref: 'WO-123' }).title).toContain('WO-123');
});

it('keeps multi-paragraph symptoms compact in lists and intact on the source visit', () => {
  const report = 'Only at opening.\n\n' + 'Listen at the fan. '.repeat(75) + 'Contact reception.';
  const job = { ...visit, reported_fault: report };
  const preview = jobLabel(job).title;
  expect(preview).toMatch(/^Only at opening. Listen at the fan[^\n]+…$/);
  expect(preview.length).toBeLessThanOrEqual(120);
  expect(jobLabel({ ...job, draftSite: 'North' }).subtitle).toBe(preview);
  expect(job.reported_fault).toBe(report);
});
