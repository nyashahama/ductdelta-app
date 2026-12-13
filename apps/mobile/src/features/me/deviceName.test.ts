import type { AuthSession } from '@/api/schemas';
import { workTime } from '@/ui/workTime';

import { deviceName, deviceRows } from './deviceName';

describe('deviceName', () => {
  it.each([
    ['bearer', 'okhttp/4.12.0', 'Android phone'],
    ['bearer', 'DuctDelta/1 CFNetwork/1568.100.1 Darwin/24.0.0', 'iPhone'],
    ['bearer', 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36', 'Android phone'],
    ['cookie', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0', 'Edge on Windows'],
    ['cookie', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 'Safari on Mac'],
    ['cookie', 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'Firefox on Linux'],
    ['cookie', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36', 'Chrome on Linux'],
    ['cookie', 'Mozilla/5.0 (iPhone) AppleWebKit/605.1 CriOS/133 Mobile Safari/605', 'Chrome on iPhone'],
    ['cookie', 'Mozilla/5.0 (iPhone) AppleWebKit/605.1 FxiOS/99 Mobile Safari/605', 'Firefox on iPhone'],
    ['cookie', 'Mozilla/5.0 (iPad; CPU OS like Mac OS X) EdgiOS/100 Mobile Safari/605', 'Edge on iPad'],
    ['cookie', 'Mozilla/5.0 (Linux; Android 14) Chrome/125 Mobile Safari/537 EdgA/125', 'Edge on Android'],
    ['cookie', null, 'Web browser'],
    ['bearer', null, 'Phone'],
    ['bearer', 'curl/8.5.0', 'Phone'],
  ] as const)('%s %s → %s', (kind, ua, name) => {
    expect(deviceName(kind, ua)).toBe(name);
  });
});

it('keeps this phone first and identifies lookalike sign-ins even if the list refreshes in another order', () => {
  const { dateTime } = workTime('Africa/Johannesburg');
  const base: AuthSession = {
    id: 'current', kind: 'bearer', current: true, user_agent: 'okhttp/4',
    created_at: '2026-06-01T10:00:00Z', last_seen_at: '2026-06-01T10:00:00Z',
  };
  const first = { ...base, id: 'a', current: false, created_at: '2026-06-02T10:20:52.1Z', last_seen_at: '2026-06-02T11:00:00Z' };
  const second = { ...first, id: 'b', created_at: '2026-06-02T10:20:52.2Z', last_seen_at: '2026-06-02T11:00:00.5Z' };
  const third = { ...first, id: 'c', created_at: '2026-06-02T10:20:58Z', last_seen_at: '2026-06-02T11:00:01Z' };
  const rows = deviceRows([first, third, base, second], dateTime);
  expect(rows.map(row => row.id)).toEqual(['current', 'c', 'b', 'a']);
  expect(rows.map(row => row.signedInAt)).toEqual([
    '1 Jun 2026, 12:00', '2 Jun 2026, 12:20:58', '2 Jun 2026, 12:20:52 · 2 of 2', '2 Jun 2026, 12:20:52 · 1 of 2',
  ]);
  expect(deviceRows([second, first, third, base], dateTime)).toEqual(rows);
});
