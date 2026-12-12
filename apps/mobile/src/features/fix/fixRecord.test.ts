import type { FixRecord } from '@/api/schemas';

import { canEditFix, editSummary, fixFromRecord, toFixPatch } from './fixRecord';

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
