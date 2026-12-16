import type { JobDetail } from '@/api/schemas';

import { workTime } from '@/ui/workTime';

import { assignmentLabel, jobLabel, workday, resumeTarget, distinctJobs, visitReferences, searchVisitDates, visitShortcutTitle } from './day';

const visit: JobDetail = {
  id: 'visit', assigned_to: 'me', status: 'in_progress', version: 1, opened_at: '2026-12-11T06:00:00Z',
  session: { id: 'step', job_id: 'visit', status: 'active', created_at: '2026-12-11T06:01:00Z' },
};
const closed: JobDetail = { ...visit, id: 'done', status: 'closed', closed_at: '2026-12-11T08:00:00Z', fix_record_id: 'report' };

it('shows who has the job and drops stale names after reassignment', () => {
  const assigned = { ...visit, assignee: { id: 'me', name: 'Avery', active: true } };
  expect(assignmentLabel(assigned, 'lead')).toBe('Assigned to Avery');
  expect(assignmentLabel(assigned, 'me')).toBe('Assigned to you');
  expect(assignmentLabel({ ...assigned, assignee: { ...assigned.assignee, active: false } }, 'lead')).toContain('inactive');
  expect(assignmentLabel({ ...assigned, assigned_to: 'new', version: 2 }, 'lead', assigned)).toBe('Assigned to another technician');
  expect(assignmentLabel(assigned, 'lead', { ...visit, assigned_to: 'new', version: 2 })).toBe('Assigned to another technician');
  expect(assignmentLabel(assigned, 'lead', { ...visit, assigned_to: null, version: 2 })).toBeNull();
});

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

it('keeps the job, draft and work order identifiable', () => {
  const open = { ...visit, id: 'next', status: 'open' as const, session: null, reported_fault: 'Filter noise' };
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

describe('visits with the same name', () => {
  const clock = workTime('Africa/Johannesburg');
  const asset = {
    id: 'a', manufacturer_text: 'Walkair', model_text: 'WT', site_id: 'river',
    site_name: 'Orchard Centre', site_address: '4 River Avenue', serial: 'WT-201', has_manuals: false, version: 1,
  };
  const first = { ...visit, reported_fault: 'No cold air', asset_id: asset.id, asset };
  const other = { ...first, id: 'second', asset_id: 'b', asset: { ...asset, id: 'b', serial: 'WT-202' } };

  it('identifies the exact order on shortcuts for separate visits to one unit', () => {
    const earlier = { ...first, ...closed, external_ref: 'WO-007' };
    const next = { ...first, external_ref: 'WO-008' };
    expect(visitShortcutTitle(earlier, earlier)).toBe('WO-007 · Orchard Centre');
    expect(visitShortcutTitle(next, earlier)).toBe('WO-008 · Orchard Centre');
    expect(visitShortcutTitle(first, first)).toBe('Orchard Centre');
    expect(visitShortcutTitle({ ...closed, external_ref: 'WO-009' })).toBe('WO-009');
  });

  it('identifies even a single Day visit by its real work order, address and unit', () => {
    const references = visitReferences([{ ...first, external_ref: 'C-12' }], clock, { day: true });
    expect(references.get(first.id)).toBe('Work order C-12 · 4 River Avenue · Walkair WT · S/N WT-201');
  });

  it('adds the street and serial only where similar visits need distinguishing', () => {
    const third = { ...other, id: 'third', asset: { ...other.asset, site_name: 'ORCHARD   CENTRE', site_address: '41 Market Street', serial: 'WT-203' } };
    const references = visitReferences([first, other, third, { ...visit, id: 'unique', reported_fault: 'Leaking drain' }], clock);
    expect(references.size).toBe(3);
    expect(references.get(first.id)).toBe('4 River Avenue · S/N WT-201');
    expect(references.get(other.id)).toBe('4 River Avenue · S/N WT-202');
    expect(references.get(third.id)).toBe('41 Market Street · S/N WT-203');
  });

  it('uses the selected unit and unsent site without describing the previous equipment', () => {
    const pendingAsset = { ...asset, id: 'c', serial: 'WT-301', site_address: '8 Park Road', pending: true as const };
    const draft = { ...visit, id: 'draft', draftSite: 'Orchard Centre', draftAddress: '2 Edison Way' };
    const references = visitReferences([{ ...first, pendingAsset }, draft], clock);
    expect(references.get(first.id)).toBe('8 Park Road · S/N WT-301');
    expect(references.get(draft.id)).toBe('2 Edison Way');
  });

  it('never borrows the site or serial from an earlier assignment or another job', () => {
    const current = { ...other, version: 2, asset: { ...other.asset, site_name: 'New address' } };
    expect(jobLabel(current, { ...first, id: current.id }).title).toBe('New address');
    expect(jobLabel(current, { ...first, version: 3 }).title).toBe('New address');
    expect(visitReferences([first, current], clock, { details: new Map([[current.id, { ...first, id: current.id }]]) }).size).toBe(0);
  });

  it('uses a work order or the local opening time when there is no unit to tell visits apart', () => {
    const call = { ...visit, reported_fault: 'Fan stopped' };
    const otherCall = { ...call, id: 'rush', external_ref: '711-A' };
    const references = visitReferences([call, otherCall], clock);
    expect(references.get(call.id)).toBe('Opened 11 Dec 2026, 08:00');
    expect(references.get('rush')).toBe('Work order 711-A');
    const repeated = visitReferences([first, { ...first, id: 'again', opened_at: '2026-12-11T09:32:00Z' }], clock);
    expect(repeated.get(first.id)).toContain('08:00');
    expect(repeated.get('again')).toContain('11:32');
  });

  it('distinguishes same-day search hits by local time only where the identifying details match', () => {
    const again = { ...first, id: 'again', opened_at: '2026-12-11T09:32:00Z' };
    const later = { ...first, id: 'tomorrow', opened_at: '2026-12-11T22:25:00Z' };
    const ordered = { ...first, id: 'ordered', external_ref: 'WO-72' };
    expect(searchVisitDates([first], clock).get(first.id)).toBe('11 Dec 2026');
    const dates = searchVisitDates([other, again, later, first, ordered], clock);
    expect(dates.get(first.id)).toBe('Opened 11 Dec 2026, 08:00');
    expect(dates.get('again')).toBe('Opened 11 Dec 2026, 11:32');
    expect(dates.get('tomorrow')).toBe('12 Dec 2026');
    expect(dates.get('ordered')).toBe('11 Dec 2026');
    expect(dates.get(other.id)).toBe('11 Dec 2026');
  });

  it('adds seconds only to matching calls in one minute on Day, History and Search', () => {
    const near = { ...first, id: 'near', opened_at: '2026-12-11T06:00:04.815Z' };
    const far = { ...first, id: 'far', opened_at: '2026-12-11T06:01:00Z' };
    const calls = [first, near, far, other];
    for (const labels of [visitReferences(calls, clock), searchVisitDates(calls, clock)]) {
      expect(labels.get(first.id)).toContain('Opened 11 Dec 2026, 08:00:00');
      expect(labels.get('near')).toContain('Opened 11 Dec 2026, 08:00:04');
      expect(labels.get('far')).toMatch(/08:01$/);
      expect(labels.get(other.id)).not.toContain('Opened');
    }
    const past = [first, near].map((job, i) => ({
      ...job, status: 'cancelled' as const, closed_at: '2026-12-11T06:45:2' + i + 'Z',
    }));
    expect(visitReferences(past, clock).get('near')).toContain('Opened 11 Dec 2026, 08:00:04');
    expect(searchVisitDates(past, clock).get('near')).toBe('Cancelled 11 Dec 2026, 08:45:21');
  });

  it('keeps an unambiguous label across a reordered local list and a repeated daylight saving hour', () => {
    const west = workTime('America/New_York');
    const early = { ...first, id: 'early', opened_at: '2026-11-01T05:35:12Z' };
    const late = { ...first, id: 'late', opened_at: '2026-11-01T06:35:12Z' };
    const duplicate = { ...late, id: 'other' };
    const calls = [late, duplicate, early];
    const labels = searchVisitDates(calls, west);
    expect(labels.get('early')).toBe('Opened 1 Nov 2026, 01:35:12 · 1 of 3');
    expect(labels.get('late')).toContain('2 of 3');
    expect(labels.get('other')).toContain('3 of 3');
    expect(searchVisitDates([...calls].reverse(), west)).toEqual(labels);
    for (const call of calls) expect(visitReferences(calls, west).get(call.id)).toContain(labels.get(call.id));
  });

  it('distinguishes previous repairs by the time they finished on the company calendar', () => {
    const earlier = { ...first, status: 'closed' as const, closed_at: '2026-12-11T23:12:00Z' };
    const later = { ...earlier, id: 'later', closed_at: '2026-12-12T00:45:00Z' };
    const dates = searchVisitDates([earlier, later], clock);
    expect(dates.get(first.id)).toBe('Closed 12 Dec 2026, 01:12');
    expect(dates.get('later')).toBe('Closed 12 Dec 2026, 02:45');
  });

  it('includes same-day history and avoids extra labels across different company dates', () => {
    const evening = { ...first, status: 'cancelled' as const, closed_at: '2026-12-11T21:40:00Z' };
    const morning = { ...other, status: 'closed' as const, closed_at: '2026-12-11T22:25:00Z' };
    expect(visitReferences([evening, morning], clock).size).toBe(0);
    const sameDay = visitReferences([evening, { ...morning, closed_at: '2026-12-11T21:58:00Z' }], clock);
    expect(sameDay.get(other.id)).toContain('WT-202');
  });
});
