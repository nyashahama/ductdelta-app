import { ApiClient } from './client';

jest.mock('expo-constants', () => ({ expoConfig: { version: '1.0.0' } }));

function addressFor(build: string, os: string = 'android') {
  const env = jest.replaceProperty(process, 'env', { ...process.env, EXPO_PUBLIC_API_URL: build });
  let result!: { address: string; configured: boolean; appVersion: string; owner: string };
  try {
    jest.isolateModules(() => {
      jest.doMock('react-native', () => ({ Platform: { OS: os } }));
      const { apiBaseUrl, apiConfigured, appVersion } = jest.requireActual<typeof import('../config')>('../config');
      const { workOwner } = jest.requireActual<typeof import('../offline/workOwner')>('../offline/workOwner');
      result = { address: apiBaseUrl, configured: apiConfigured, appVersion, owner: workOwner('technician') };
    });
  } finally {
    env.restore();
  }
  return result;
}

it.each([
  ['web', '/v1/jobs'],
  ['ios', 'https://phone.example.test/v1/jobs'],
  ['android', 'https://phone.example.test/v1/jobs'],
])('builds the signed-in job URL for %s with a phone origin present', (os, expected) => {
  const { address, appVersion } = addressFor('https://phone.example.test/', os);
  const api = new ApiClient({ baseUrl: address, appVersion, getToken: () => 'test',
    onUnauthorized: jest.fn(), onUpgradeRequired: jest.fn() });
  expect(api.url('/v1/jobs')).toBe(expected);
});

it.each(['android', 'ios'] as const)('keeps the same saved work and login origin after an address format change on %s', os => {
  const original = addressFor('https://phone.example.test', os);
  expect(original).toMatchObject({ address: 'https://phone.example.test', configured: true });
  expect(addressFor('HTTPS://PHONE.EXAMPLE.TEST:443/', os)).toEqual(original);
  expect(addressFor('https://phone.example.test:8443', os).owner).not.toBe(original.owner);
  expect(addressFor('https://different.example.test/', os).owner).not.toBe(original.owner);
  expect(addressFor('http://phone.example.test', os).owner).not.toBe(original.owner);
});

it.each(['', 'no address', 'https://phone.example.test/v1', 'https://user@phone.example.test', 'file:///phone'])(
  'keeps a phone without a usable HTTP origin on the setup screen for %p', input => {
    expect(addressFor(input)).toMatchObject({ address: '', configured: false });
  },
);
