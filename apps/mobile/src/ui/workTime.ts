import { commonText, timeText } from '@/messages';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

function millis(value: string | number) {
  return typeof value === 'string' ? Date.parse(value) : value;
}

/** One set of formatters per company. No part of a visit depends on the phone's time zone. */
export function workTime(zone: string) {
  let timeZone = zone;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone });
  } catch {
    timeZone = 'UTC';
  }
  const clockOptions = { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
  const clock = new Intl.DateTimeFormat('en-GB', clockOptions);
  const preciseClock = new Intl.DateTimeFormat('en-GB', { ...clockOptions, second: '2-digit' });
  const zonedClock = new Intl.DateTimeFormat('en-GB', { ...clockOptions, timeZoneName: 'short' });
  const date = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric' });
  const monthDay = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short' });
  const label = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' });
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, day: 'numeric', month: 'numeric', year: 'numeric' });

  // Compare calendar dates, including across 23- and 25-hour days. This stamp is
  // for arithmetic only. It is never saved as the time the visit took place.
  function calendarDay(instant: number) {
    const fields = parts.formatToParts(instant);
    const number = (part: string) => Number(fields.find(field => field.type === part)?.value);
    return Date.UTC(number('year'), number('month') - 1, number('day'));
  }

  function visitDay(iso: string) {
    const instant = Date.parse(iso);
    const fields = Number.isFinite(instant) ? date.formatToParts(instant) : [];
    const get = (part: string) => fields.find(field => field.type === part)?.value ?? '';
    return { day: get('day'), month: get('month'), year: get('year') };
  }

  function time(value: string | number) {
    const instant = millis(value);
    return Number.isFinite(instant) ? clock.format(instant) : '';
  }

  function shortDate(iso: string) {
    const instant = Date.parse(iso);
    return Number.isFinite(instant) ? date.format(instant) : '';
  }

  function dateTime(iso: string, precision: 'minute' | 'second' = 'minute') {
    const instant = Date.parse(iso);
    if (!Number.isFinite(instant)) return '';
    const format = precision === 'second' ? preciseClock : clock;
    return date.format(instant) + ', ' + format.format(instant);
  }

  function zonedDateTime(iso: string) {
    const instant = Date.parse(iso);
    return Number.isFinite(instant) ? date.format(instant) + ', ' + zonedClock.format(instant) : '';
  }

  function todayLabel(now = Date.now()) {
    return label.format(now);
  }

  function nearbyDates(now = Date.now()) {
    const stamp = calendarDay(now);
    const iso = (value: number) => new Date(value).toISOString().slice(0, 10);
    return { today: iso(stamp), tomorrow: iso(stamp + day) };
  }

  function isToday(iso: string, now = Date.now()) {
    const instant = Date.parse(iso);
    return Number.isFinite(instant) && calendarDay(instant) === calendarDay(now);
  }

  function syncTime(at: number, now = Date.now()) {
    const prefix = calendarDay(at) === calendarDay(now) ? '' : date.format(at) + ', ';
    return prefix + zonedClock.format(at);
  }

  function relativeTime(iso: string, now = Date.now()) {
    const then = Date.parse(iso);
    if (!Number.isFinite(then)) return '';
    const delta = now - then;
    if (delta < minute) return timeText.justNow;
    if (delta < hour) return timeText.minutesAgo(Math.floor(delta / minute));
    const today = calendarDay(now);
    const visit = calendarDay(then);
    const days = (today - visit) / day;
    if (days === 0) return timeText.hoursAgo(Math.floor(delta / hour));
    if (days === 1) return timeText.yesterday;
    if (new Date(visit).getUTCFullYear() !== new Date(today).getUTCFullYear()) return date.format(then);
    return days < 6 ? label.format(then) : monthDay.format(then);
  }

  function relativeTimeInSentence(iso: string, now = Date.now()) {
    const age = relativeTime(iso, now);
    return age === timeText.justNow || age === timeText.yesterday ? age.toLowerCase() : age;
  }

  function calendarDate(value: string, { year = 'auto', now = Date.now() }: { year?: 'auto' | 'always'; now?: number } = {}) {
    const instant = Date.parse(value);
    if (!Number.isFinite(instant)) return '';
    // An installation date already names a day. It is not an instant at midnight.
    const stamp = /^\d{4}-\d{2}-\d{2}$/.test(value) ? instant : calendarDay(instant);
    const withYear = year === 'always' || new Date(stamp).getUTCFullYear() !== new Date(calendarDay(now)).getUTCFullYear();
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC', day: 'numeric', month: 'long',
      ...(withYear ? { year: 'numeric' } : { weekday: 'long' }),
    }).format(stamp);
  }

  return { calendarDate, dateTime, isToday, nearbyDates, relativeTime, relativeTimeInSentence, shortDate, syncTime, time, todayLabel, visitDay, zonedDateTime };
}

type VisitTime = { id: string; at: string; group?: string; sequence?: number };

/** Preserve short times until two visits with the same details look alike.
 * A clock change can repeat a whole hour, including the seconds. */
export function distinctVisitTimes(visits: VisitTime[], dateTime: ReturnType<typeof workTime>['dateTime']) {
  const names = new Map<string, string>();
  function matches(items: VisitTime[], precision: 'minute' | 'second') {
    const groups = new Map<string, VisitTime[]>();
    for (const item of items) {
      const stamp = dateTime(item.at, precision);
      names.set(item.id, stamp);
      const key = JSON.stringify([item.group, stamp]);
      const group = groups.get(key);
      if (group) group.push(item);
      else groups.set(key, [item]);
    }
    return [...groups.values()].filter(group => group.length > 1);
  }

  for (const minute of matches(visits, 'minute')) {
    for (const ties of matches(minute, 'second')) {
      ties.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)
        || (a.sequence ?? 0) - (b.sequence ?? 0)
        || a.id.localeCompare(b.id));
      ties.forEach(({ id }, i) => names.set(id, names.get(id) + ' · ' + commonText.position(i + 1, ties.length)));
    }
  }
  return names;
}
