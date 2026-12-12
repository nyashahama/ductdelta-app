import { encodeRecheck, readRecheck, splitRecheck } from './recheck';

const before = { value: 165, unit: 'Pa' } as const;

it('retains service notes and recovers a real post-repair reading from a saved report', () => {
  const note = encodeRecheck('Filter replaced.', 4, before, 75);
  expect(note).toContain('165 Pa');
  expect(note).toContain('75 Pa');
  expect(note).toContain('Filter replaced.');
  expect(readRecheck(note, 4, before)).toBe(75);
  expect(readRecheck(note, 5, before)).toBeNull();
  expect(readRecheck(note, 4, { ...before, value: 170 })).toBeNull();
  expect(readRecheck(note, 4, { ...before, unit: 'VAC' })).toBeNull();
});

it('does not infer a measurement from unrelated notes or invalid data', () => {
  expect(readRecheck('Pressure at 75 Pa.', 4, before)).toBeNull();
  expect(readRecheck(null, 4, before)).toBeNull();
  expect(readRecheck(encodeRecheck('', 4, before, 5000000), 4, before)).toBeNull();
  expect(readRecheck(encodeRecheck('', 4, before, 0), 4, before)).toBe(0);
});

it('edits only the service notes while preserving the exact matching measurement', () => {
  const header = 'Repair check (step 4): 165 Pa before, 75.00 Pa after.';
  const original = header + '\nFilter replaced.\nReturn in July.';
  const edit = splitRecheck(original, 4, before);
  expect(edit).toEqual({ after: 75, notes: 'Filter replaced.\nReturn in July.' });
  expect(encodeRecheck('New notes', 4, before, 75, original)).toBe(header + '\nNew notes');
  expect(encodeRecheck('', 4, before, 0, original)).toBe(encodeRecheck('', 4, before, 0));
  expect(splitRecheck(header, 4, before)).toEqual({ after: 75, notes: '' });
});

it('keeps all text editable if a check is missing, invalid or belongs to a different step', () => {
  expect(splitRecheck(null, 4, before)).toEqual({ after: null, notes: '' });
  for (const notes of ['Service notes', encodeRecheck('', 3, before, 100), encodeRecheck('', 4, before, 5000000)]) {
    expect(splitRecheck(notes, 4, before)).toEqual({ after: null, notes });
  }
});
