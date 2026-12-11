import { ApiClient } from './client';
import { signOut } from './endpoints';
import { ApiError, NetworkError } from './errors';

function setup(fetcher: (url: string, init: RequestInit) => Promise<unknown>) {
  let token = 'original';
  const unauthorized = jest.fn();
  const api = new ApiClient({
    appVersion: '1.0.0', baseUrl: 'https://api.test',
    getToken: () => token,
    onUnauthorized: unauthorized,
    onUpgradeRequired: jest.fn(),
    fetch: fetcher as typeof fetch,
  });
  return { api, unauthorized, switchSession: () => { token = 'other'; } };
}

function reply(status: number, body = '{}') {
  return { status, ok: status >= 200 && status < 300, headers: new Headers(), text: async () => body };
}

it('keeps the bearer when signing out an expired device without starting expired-session cleanup', async () => {
  const { api, unauthorized } = setup(async (_, init) => {
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer original');
    return reply(401);
  });
  await expect(signOut(api)).rejects.toBeInstanceOf(ApiError);
  expect(unauthorized).not.toHaveBeenCalled();
  await expect(api.request('GET', '/v1/me')).rejects.toBeInstanceOf(ApiError);
  expect(unauthorized).toHaveBeenCalledTimes(1);
});

it.each([200, 401])('ignores a delayed %i reply from a previous sign-in', async (status) => {
  const { api, unauthorized, switchSession } = setup(async () => reply(status, '{"items":["previous"]}'));
  const read = api.request('GET', '/v1/jobs');
  switchSession();
  await expect(read).rejects.toThrow();
  expect(unauthorized).not.toHaveBeenCalled();
});

it('applies the request deadline until the body has arrived', async () => {
  const { api } = setup(async (_, init) => ({
    ...reply(200), text: () => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve('{}'), 200);
      init.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new Error('interrupted'));
      });
    }),
  }));
  await expect(api.request('GET', '/v1/jobs', { timeoutMs: 10 })).rejects.toMatchObject({ timedOut: true });
});

it('treats an interrupted success body as a network failure so sync can retry safely', async () => {
  const { api } = setup(async () => ({ ...reply(200), text: async () => { throw new Error('lost connection'); } }));
  await expect(api.request('POST', '/v1/sync')).rejects.toBeInstanceOf(NetworkError);
});
