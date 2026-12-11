import type { FixRecord } from '@/api/schemas';

import { canEditFix, fixFromRecord, toFixPatch } from './fixRecord';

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
