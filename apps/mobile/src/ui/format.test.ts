import { initials, equipmentName, jobStatusLook, percent, quantityText } from './format';
import { workTime } from './workTime';

const { calendarDate, relativeTime } = workTime(Intl.DateTimeFormat().resolvedOptions().timeZone);

describe('format', () => {
  const now = new Date(2026, 11, 11, 15, 0, 0).getTime();

  it('describes recent times relatively', () => {
    expect(relativeTime(new Date(now - 20_000).toISOString(), now)).toBe('Just now');
    expect(relativeTime(new Date(now - 12 * 60_000).toISOString(), now)).toBe('12 min ago');
    expect(relativeTime(new Date(now - 3 * 3_600_000).toISOString(), now)).toBe('3 h ago');
    expect(relativeTime(new Date(2026, 11, 10, 9, 0).toISOString(), now)).toBe('Yesterday');
    expect(relativeTime('not a date', now)).toBe('');
  });

  it('labels statuses and readings in plain words', () => {
    expect(jobStatusLook('in_progress').label).toBe('In progress');
    expect(quantityText({ value: 24.6, unit: 'VAC' })).toBe('24.6 V AC');
    expect(quantityText({ value: 68, unit: 'degF' })).toBe('68 °F');
    expect(percent(0.456)).toBe('46%');
    expect(equipmentName({ manufacturer_text: 'Fixture', model_text: 'Bench 4' })).toBe('Fixture Bench 4');
    expect(equipmentName(null)).toBeNull();
  });

  it('names calendar days, with the year only when it differs', () => {
    const now = new Date(2026, 11, 11, 10, 0).getTime();
    expect(calendarDate('2021-04-12', { now })).toMatch(/April 12.*2021/);
    expect(calendarDate(new Date(2026, 9, 8, 14, 0).toISOString(), { now })).toMatch(/October 8/);
    expect(calendarDate(new Date(2026, 9, 8, 14, 0).toISOString(), { now })).not.toMatch(/2026/);
    expect(calendarDate('2026-10-08', { now, year: 'always' })).toMatch(/October 8.*2026/);
    expect(calendarDate('nonsense', { now })).toBe('');
  });

  it('keeps a date-only value on its calendar day in any time zone', () => {
    // Parsed as UTC midnight, 2021-04-12 would be 11 April west of Greenwich.
    expect(calendarDate('2021-04-12', { year: 'always' })).toMatch(/12/);
  });
});

it('identifies the signed-in technician by first and last initials, including single names', () => {
  expect(initials('  Alex   Sam Rivera ')).toBe('AR');
  expect(initials('éloïse d’Arcy')).toBe('ÉD');
  expect(initials('李')).toBe('李');
  expect(initials('   ')).toBe('');
});
