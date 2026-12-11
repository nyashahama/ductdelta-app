import { deviceName } from './deviceName';

describe('deviceName', () => {
  it.each([
    ['bearer', 'okhttp/4.12.0', 'Android phone'],
    ['bearer', 'DuctDelta/1 CFNetwork/1568.100.1 Darwin/24.0.0', 'iPhone'],
    ['bearer', 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36', 'Android phone'],
    ['cookie', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0', 'Edge on Windows'],
    ['cookie', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 'Safari on Mac'],
    ['cookie', 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'Firefox on Linux'],
    ['cookie', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36', 'Chrome on Linux'],
    ['cookie', null, 'Web browser'],
    ['bearer', null, 'Phone'],
    ['bearer', 'curl/8.5.0', 'Phone'],
  ] as const)('%s %s → %s', (kind, ua, name) => {
    expect(deviceName(kind, ua)).toBe(name);
  });
});
