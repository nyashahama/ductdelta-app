import { encodeRecheck, readRecheck, splitRecheck } from './recheck';

const card = { seq: 4, step_number: 1 };
const before = { value: 165, unit: 'Pa' } as const;

it('retains service notes and recovers a real post-repair reading from a saved report', () => {
  const note = encodeRecheck('Filter replaced.', card, before, 75);
  expect(note).toContain('165 Pa');
  expect(note).toContain('75 Pa');
  expect(note).toContain('Filter replaced.');
  expect(readRecheck(note, card, before)).toBe(75);
  expect(readRecheck(note, { ...card, seq: 5 }, before)).toBeNull();
  expect(readRecheck(note, card, { ...before, value: 170 })).toBeNull();
  expect(readRecheck(note, card, { ...before, unit: 'VAC' })).toBeNull();
});

it('does not infer a measurement from unrelated notes or invalid data', () => {
  expect(readRecheck('Pressure at 75 Pa.', card, before)).toBeNull();
  expect(readRecheck(null, card, before)).toBeNull();
  expect(readRecheck(encodeRecheck('', card, before, 5000000), card, before)).toBeNull();
  expect(readRecheck(encodeRecheck('', card, before, 0), card, before)).toBe(0);
});

it('edits only the service notes while preserving the exact matching measurement', () => {
  const header = 'Repair check (step 4): 165 Pa before, 75.00 Pa after.';
  const original = header + '\nFilter replaced.\nReturn in July.';
  const edit = splitRecheck(original, card, before);
  expect(edit).toEqual({ after: 75, notes: 'Filter replaced.\nReturn in July.' });
  expect(encodeRecheck('New notes', card, before, 75, original)).toBe(header + '\nNew notes');
  expect(encodeRecheck('', card, before, 0, original)).toBe(encodeRecheck('', card, before, 0));
  expect(splitRecheck(header, card, before)).toEqual({ after: 75, notes: '' });
});

it('keeps all text editable if a check is missing, invalid or belongs to a different step', () => {
  expect(splitRecheck(null, card, before)).toEqual({ after: null, notes: '' });
  for (const notes of ['Service notes', encodeRecheck('', { ...card, seq: 3 }, before, 100), encodeRecheck('', card, before, 5000000)]) {
    expect(splitRecheck(notes, card, before)).toEqual({ after: null, notes });
  }
});

it('names the visible check in a handoff and still verifies its event and measurement', () => {
  const line = encodeRecheck('Filter replaced.', card, before, 75);
  expect(line).toContain('step 1, ref 4');
  expect(readRecheck(line, { ...card, step_number: 2 }, before)).toBeNull();
  expect(readRecheck(line, { ...card, seq: 1 }, before)).toBeNull();
  expect(splitRecheck(line, card, before)).toEqual({ after: 75, notes: 'Filter replaced.' });
});

it('matches old reports by event sequence only, even when that number is also a step', () => {
  const legacy = 'Repair check (step 4): 165 Pa before, 75 Pa after.';
  expect(readRecheck(legacy, card, before)).toBe(75);
  expect(readRecheck(legacy, { seq: 10, step_number: 4 }, before)).toBeNull();
  expect(encodeRecheck('New note', card, before, 76, legacy)).toContain('step 1, ref 4');
});
