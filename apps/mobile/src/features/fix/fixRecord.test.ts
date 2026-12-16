import type { FixRecord } from '@/api/schemas';

import { canEditFix, customerRepair, editSummary, fixFromRecord, newerReport, serviceSummary, toFixPatch } from './fixRecord';

it('keeps the work and notes but removes an unsupported claim from a cached service summary', () => {
  const notes = 'Verification: Site locked. No test possible.';
  const fsm_summary = 'Action taken: Inspected panel\nService at visit: Repaired and checked\nNotes: ' + notes;
  const old = { notes, fsm_summary, service_result: 'restored' as const };
  expect(serviceSummary(old)).toBe('Action taken: Inspected panel\nNotes: ' + notes);
  const valid = { ...old, notes: 'Verification: Ran normally', fsm_summary: fsm_summary.replace(notes, 'Verification: Ran normally') };
  expect(serviceSummary(valid)).toBe(valid.fsm_summary);
});

const record = {
  id: 'record',
  confirmed_by: 'technician',
  editable_until: '2026-12-12T12:00:00Z',
  symptom: 'Warm air',
  root_cause: 'Wrong schedule',
  action: 'Restored schedule',
  notes: 'Checked with manager',
  fault_codes: ['F12'],
  parts_used: [{ part_number: 'FILTER', description: null, quantity: 2 }],
  refrigerant: [{ refrigerant: 'R-410A', recovered_lb: 0, charged_lb: 1 }],
} satisfies Partial<FixRecord>;

test('the author can edit before the deadline and before review', () => {
  expect(canEditFix(record, { id: 'technician', role: 'tech' }, Date.parse('2026-12-12T11:59:59Z'))).toBe(true);
  expect(canEditFix(record, { id: 'technician', role: 'tech' }, Date.parse(record.editable_until))).toBe(false);
  expect(canEditFix(record, { id: 'other', role: 'tech' }, 0)).toBe(false);
  const reviewed = { ...record, reviewed_at: record.editable_until };
  expect(canEditFix(reviewed, { id: 'technician', role: 'tech' }, 0)).toBe(false);
  expect(canEditFix(reviewed, { id: 'lead', role: 'lead' }, Date.parse('2026-12-13'))).toBe(true);
});

test('copies unsaved text exactly, including an unfinished part and a code not yet added', () => {
  const original = fixFromRecord(record, null);
  const text = editSummary({ ...original, action: 'My work', pendingCode: 'E4',
    parts: [{ ...original.parts[0]!, quantity: '2,' }] });
  for (const part of ['My work', record.root_cause, record.notes, 'FILTER', '2,', 'R-410A', 'F12', 'E4']) {
    expect(text).toContain(part);
  }
  expect(text).not.toContain(record.action);
  expect(text).not.toContain(original.parts[0]!.key);
});

test('editing a report preserves the parts and refrigerant and leaves immutable fields out of PATCH', () => {
  const form = fixFromRecord(record, 'R-410A');
  expect(toFixPatch({ ...form, notes: ' ', action: '  Restored occupied schedule.  ' })).toEqual({
    root_cause: record.root_cause,
    action: 'Restored occupied schedule.',
    notes: null,
    fault_codes: record.fault_codes,
    parts_used: record.parts_used,
    refrigerant: record.refrigerant,
  });
});

test('a conflict can only supply a newer complete copy of the report being edited', () => {
  const original = { ...record, asset_id: 'unit', job_id: 'visit', session_id: 'session',
    fsm_summary: 'Summary', confirmed_at: '2026-12-11T12:00:00Z', version: 1, outcome: 'unknown' } satisfies FixRecord;
  const latest = { ...original, version: 2, action: 'Work added by another editor' };
  expect(newerReport(original, latest)).toEqual(latest);
  for (const invalid of [null, original, { ...latest, action: 1 }, { ...latest, id: 'another' },
    { ...latest, job_id: 'other visit' }, { ...latest, asset_id: 'other unit' }, { ...latest, session_id: null }]) {
    expect(newerReport(original, invalid)).toBeUndefined();
  }
});

it('shares only confirmed work and service at the visit, with no automatic status for older reports', () => {
  const completed = { action: 'Secured the cover', notes: 'Private details', team_note: 'Coaching' };
  expect(customerRepair(completed)).toBe('Work performed: Secured the cover');
  expect(customerRepair({ ...completed, service_result: 'restored' })).toBe('Work performed: Secured the cover');
  expect(customerRepair({ ...completed, service_result: 'restored', notes: 'Verification: No vibration on restart' }))
    .toBe('Work performed: Secured the cover\nService was working when we checked it during this visit.');
  expect(customerRepair({ ...completed, service_result: 'restored', notes: 'Verification: Site locked. No test possible.' }))
    .toBe('Work performed: Secured the cover');
  expect(customerRepair({ ...completed, service_result: 'unverified' }))
    .toBe('Work performed: Secured the cover\nWe were unable to verify service during this visit.');
  expect(toFixPatch({ ...fixFromRecord(record, null), service_result: 'unverified' }).service_result).toBe('unverified');
});
