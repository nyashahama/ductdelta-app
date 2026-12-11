import type { AuthSession } from '@/api/schemas';

type Table = [RegExp, string][];

// Order matters: Edge and Chrome also claim Safari; Chrome on Android claims Linux.
const browsers: Table = [
  [/Edg\//, 'Edge'],
  [/Firefox\//, 'Firefox'],
  [/Chrome\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
const systems: Table = [
  [/Android/, 'Android'],
  [/iPhone|iPad/, 'iPhone'],
  [/Windows/, 'Windows'],
  [/Macintosh|Mac OS X/, 'Mac'],
  [/Linux|X11/, 'Linux'],
];
// The app's own requests: OkHttp on Android, CFNetwork on iOS.
const phones: Table = [
  [/okhttp|Android/i, 'Android phone'],
  [/CFNetwork|Darwin|iPhone|iPad/, 'iPhone'],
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
    return browser && system ? `${browser} on ${system}` : (browser ?? 'Web browser');
  }
  return lookup(phones, agent) ?? 'Phone';
}
