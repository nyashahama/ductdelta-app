import { initials, equipmentName, visitUnit, jobStatusLook, outcomeLook, percent, quantityText } from './format';
import { workTime } from './workTime';

const { calendarDate, relativeTime } = workTime(Intl.DateTimeFormat().resolvedOptions().timeZone);

describe('format', () => {
  it('requires a lead decision for held labels, even on a previously saved report', () => {
    for (const source of [null, undefined, 'labeller'] as const) {
      expect(outcomeLook('held', source)).toEqual(outcomeLook('unknown'));
    }
    expect(outcomeLook('held', 'lead')).toMatchObject({ label: 'Lead confirmed fix held', tone: 'verified' });
    expect(outcomeLook('callback', 'labeller').label).toBe('Possible callback');
    expect(outcomeLook('callback', 'lead').label).toBe('Confirmed callback');
  });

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

  it('identifies the active equipment when two visits share a model and site', () => {
    const asset = { manufacturer_text: 'Aurora Comfort', model_text: 'AR-48TC', site_name: 'Orchard', serial: 'AC2291047' };
    expect(visitUnit(asset)).toEqual({
      caption: 'AR-48TC · S/N AC2291047', spoken: 'Aurora Comfort AR-48TC. Serial number AC2291047',
    });
    expect(visitUnit({ ...asset, serial: 'AC2291048' }).caption).toBe('AR-48TC · S/N AC2291048');
    expect(visitUnit({ ...asset, serial: '  ' }).caption).toBe('Aurora Comfort AR-48TC');
    expect(visitUnit({ ...asset, site_name: undefined }).caption).toBe('S/N AC2291047');
    expect(visitUnit({ ...asset, site_name: undefined, serial: null }).caption).toBeNull();
    expect(visitUnit(undefined).caption).toBeNull();
  });

  it('keeps the unit suffix in the compact preview and the full number for voice readers', () => {
    const serial = 'ABC12345'.repeat(11) + '3904Z5X11042';
    const asset = { site_name: 'Orchard', manufacturer_text: 'Air', model_text: 'EX'.repeat(49), serial };
    const ref = visitUnit(asset);
    expect(ref.caption).toMatch(/S\/N …3904Z5X11042$/);
    expect(ref.caption!.length).toBeLessThan(34);
    expect(ref.spoken).toBe(`Air ${asset.model_text}. Serial number ${serial}`);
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
  expect(initials('A\u0301ngel Gómez')).toBe('ÁG');
  expect(initials('ßilva West')).toBe('SW');
  expect(initials('   ')).toBe('');
});
