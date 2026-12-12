import appConfig from '../app.config';

const input = { config: { name: 'Field', slug: 'field' }, projectRoot: '.', staticConfigPath: null, packageJsonPath: null };

function resolve(api = '', store = '', release = true, previewEmail = '') {
  const env = jest.replaceProperty(process, 'env', {
    NODE_ENV: 'test',
    EXPO_PUBLIC_API_URL: api,
    EXPO_PUBLIC_UPDATE_URL: store,
    EXPO_PUBLIC_PREVIEW_EMAIL: previewEmail,
    DUCTDELTA_RELEASE: release ? '1' : '0',
  });
  try {
    return appConfig(input);
  } finally {
    env.restore();
  }
}

it.each(['', 'http://service.test', 'https://localhost:8080', 'https://127.0.0.1', 'https://localhost.',
  'https:service.test', 'https://user:pass@service.test', 'https://service.test/v1',
  'https://service.test?auth=1', 'https://service.test/#x', 'https://service.test/..'])(
  'blocks a release with an unusable or unsafe API origin (%s)', value => {
    expect(() => resolve(value)).toThrow('EXPO_PUBLIC_API_URL');
  });

it('accepts a build-time HTTPS origin, with an optional store link', () => {
  const origin = 'https://service.test:8443/';
  expect(resolve(origin)).toEqual(input.config);
  expect(resolve(origin, 'https://store.example.test/listing?id=app')).toEqual(input.config);
  expect(() => resolve(origin, 'file:///listing')).toThrow('EXPO_PUBLIC_UPDATE_URL');
});

it('allows local Metro and the same-origin browser harness without a release address', () => {
  expect(resolve('', '', false)).toEqual(input.config);
  expect(resolve('http://127.0.0.1:9000', '', false)).toEqual(input.config);
});

it('keeps a tester’s address out of production builds', () => {
  const origin = 'https://api.example.test';
  const tester = 'field@example.test';
  expect(resolve(origin, '', false, tester)).toEqual(input.config);
  expect(() => resolve(origin, '', true, tester)).toThrow('EXPO_PUBLIC_PREVIEW_EMAIL');
});
