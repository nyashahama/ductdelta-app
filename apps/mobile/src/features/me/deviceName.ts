import type { AuthSession } from '@/api/schemas';
import { deviceText } from '@/messages';
import { distinctVisitTimes, type workTime } from '@/ui/workTime';

type Table = [RegExp, string][];

// Order matters: Edge and Chrome also claim Safari; Chrome on Android claims Linux.
const browsers: Table = [
  [/Edg(?:A|iOS)?\//, deviceText.edge],
  [/(?:Firefox|FxiOS)\//, deviceText.firefox],
  [/(?:Chrome|CriOS)\//, deviceText.chrome],
  [/Safari\//, deviceText.safari],
];
const systems: Table = [
  [/Android/, deviceText.android],
  [/iPhone/, deviceText.iPhone],
  [/iPad/, deviceText.iPad],
  [/Windows/, deviceText.windows],
  [/Macintosh|Mac OS X/, deviceText.mac],
  [/Linux|X11/, deviceText.linux],
];
// The app's own requests: OkHttp on Android, CFNetwork on iOS.
const phones: Table = [
  [/okhttp|Android/i, deviceText.androidPhone],
  [/iPad/, deviceText.iPad],
  [/CFNetwork|Darwin|iPhone/, deviceText.iPhone],
];

function lookup(table: Table, ua: string): string | null {
  return table.find(([pattern]) => pattern.test(ua))?.[1] ?? null;
}

/** A name a person recognises for a signed-in device, from its user agent. */
export function deviceName(kind: AuthSession['kind'], ua: string | null | undefined): string {
  const agent = ua ?? '';
  if (kind === 'cookie') {
    const browser = lookup(browsers, agent);
    const system = lookup(systems, agent);
    return browser && system ? deviceText.browserOn(browser, system) : (browser ?? deviceText.browser);
  }
  return lookup(phones, agent) ?? deviceText.phone;
}

export type DeviceRow = Pick<AuthSession, 'id' | 'kind' | 'current' | 'last_seen_at'> & {
  name: string;
  signedInAt: string;
};

export function deviceRows(sessions: AuthSession[], dateTime: ReturnType<typeof workTime>['dateTime']): DeviceRow[] {
  const rows = sessions.map(session => ({
    id: session.id, kind: session.kind, current: session.current,
    name: deviceName(session.kind, session.user_agent),
    created_at: session.created_at, last_seen_at: session.last_seen_at,
  }));
  const times = distinctVisitTimes(rows.map(row => ({
    id: row.id, at: row.created_at, group: row.name,
  })), dateTime);
  return rows.sort((a, b) =>
    Number(b.current) - Number(a.current)
    || Date.parse(b.last_seen_at) - Date.parse(a.last_seen_at)
    || Date.parse(b.created_at) - Date.parse(a.created_at)
    || a.id.localeCompare(b.id)
  ).map(({ created_at, ...row }) => ({ ...row, signedInAt: times.get(row.id) ?? dateTime(created_at) }));
}
