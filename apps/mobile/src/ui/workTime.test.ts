import { workTime } from './workTime';

const cape = workTime('Africa/Johannesburg');
const pacific = workTime('America/Los_Angeles');

it('places visits on the company day even while travelling across midnight and New Year', () => {
  const instant = '2026-12-31T23:35:00Z';
  const now = Date.parse('2027-01-01T08:05:00Z');
  expect(cape.time(instant)).toBe('01:35');
  expect(cape.isToday(instant, now)).toBe(true);
  expect(cape.visitDay(instant)).toEqual({ day: '1', month: 'Jan', year: '2027' });
  expect(cape.todayLabel(now)).toMatch(/^Fri,? 1 Jan$/);
  expect(cape.calendarDate(instant, { now })).toContain('January 1');
  expect(pacific.time(instant)).toBe('15:35');
  expect(pacific.isToday(instant, now)).toBe(false);
  expect(pacific.relativeTime(instant, now)).toBe('Yesterday');
  expect(pacific.dateTime(instant)).toContain('31 Dec 2026');
  expect(pacific.calendarDate(instant, { now })).toContain('December 31, 2026');
});

it('reads naturally after Saved or Active and preserves names in older dates', () => {
  const now = Date.parse('2026-05-18T13:00:00Z');
  expect(cape.relativeTimeInSentence('2026-05-18T12:59:48Z', now)).toBe('just now');
  expect(cape.relativeTimeInSentence('2026-05-17T08:00:00Z', now)).toBe('yesterday');
  expect(cape.relativeTimeInSentence('2026-05-14T23:30:00Z', now)).toMatch(/^Fri,? 15 May$/);
  expect(cape.relativeTimeInSentence('2026-04-30T23:30:00Z', now)).toBe('1 May');
  expect(cape.relativeTimeInSentence('2025-04-30T23:30:00Z', now)).toBe('1 May 2025');
});

it('includes the company time zone and the date of an earlier sync', () => {
  const at = Date.parse('2026-12-31T23:35:00Z');
  const now = Date.parse('2027-01-01T08:05:00Z');
  expect(workTime('UTC').syncTime(at, now)).toBe('31 Dec 2026, 23:35 UTC');
  expect(cape.syncTime(at, now)).toMatch(/^01:35 (GMT\+2|SAST)$/);
  expect(workTime('Invalid/Timezone').syncTime(at, at)).toBe('23:35 UTC');
});

it('distinguishes lead replies that share the same local minute when clocks go back', () => {
  const first = pacific.zonedDateTime('2026-11-01T08:10:00Z');
  const next = pacific.zonedDateTime('2026-11-01T09:10:00Z');
  expect(first).toMatch(/^1 Nov 2026, 01:10 (GMT-7|PDT)$/);
  expect(next).toMatch(/^1 Nov 2026, 01:10 (GMT-8|PST)$/);
  expect(pacific.zonedDateTime('')).toBe('');
});

it('counts calendar days across short and long daylight-saving days', () => {
  // In Los Angeles, Sunday 8 March lasts 23 hours and 1 November lasts 25.
  expect(pacific.relativeTime('2026-03-08T07:45:00Z', Date.parse('2026-03-09T07:15:00Z'))).not.toBe('Yesterday');
  expect(pacific.relativeTime('2026-11-01T07:05:00Z', Date.parse('2026-11-02T08:20:00Z'))).toBe('Yesterday');
});

it('never shifts a date-only installation or crashes on an unsupported zone or empty date', () => {
  expect(pacific.calendarDate('2021-04-12', { year: 'always' })).toBe('April 12, 2021');
  expect(workTime('Invalid/Timezone').time('2026-01-02T08:30:00Z')).toBe('08:30');
  expect(cape.calendarDate('unknown')).toBe('');
  expect(cape.time('')).toBe('');
  expect(cape.isToday('')).toBe(false);
});

it('offers the company date and the next calendar date over a year boundary and clock changes', () => {
  const instant = Date.parse('2026-12-31T23:35:00Z');
  expect(cape.nearbyDates(instant)).toEqual({ today: '2027-01-01', tomorrow: '2027-01-02' });
  expect(pacific.nearbyDates(instant)).toEqual({ today: '2026-12-31', tomorrow: '2027-01-01' });
  expect(pacific.nearbyDates(Date.parse('2026-03-08T07:30:00Z')).tomorrow).toBe('2026-03-08');
  expect(pacific.nearbyDates(Date.parse('2026-11-01T07:05:00Z')).tomorrow).toBe('2026-11-02');
});
