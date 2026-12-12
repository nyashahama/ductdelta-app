import { ApiClient } from './client';

jest.mock('expo-constants', () => ({ expoConfig: { version: '1.0.0' } }));

it.each([
  ['web', '/v1/jobs'],
  ['ios', 'https://phone.example.test/v1/jobs'],
  ['android', 'https://phone.example.test/v1/jobs'],
])('builds the signed-in job URL for %s with a phone origin present', (os, expected) => {
  const env = jest.replaceProperty(process, 'env', { ...process.env, EXPO_PUBLIC_API_URL: 'https://phone.example.test/' });
  try {
    jest.isolateModules(() => {
      jest.doMock('react-native', () => ({ Platform: { OS: os } }));
      const { apiBaseUrl, appVersion } = jest.requireActual<typeof import('../config')>('../config');
      const api = new ApiClient({ baseUrl: apiBaseUrl, appVersion, getToken: () => 'test',
        onUnauthorized: jest.fn(), onUpgradeRequired: jest.fn() });
      expect(api.url('/v1/jobs')).toBe(expected);
    });
  } finally {
    env.restore();
  }
});
