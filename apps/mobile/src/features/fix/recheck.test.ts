import { encodeRecheck, readRecheck } from './recheck';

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
