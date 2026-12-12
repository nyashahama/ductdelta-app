import { ApiClient } from './client';
import { endpointCatalog, listJobs, signOut } from './endpoints';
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

it('sends the selected job list, cursor and literal search through the documented query parameters', async () => {
  const requests: URL[] = [];
  const { api } = setup(async url => {
    requests.push(new URL(url));
    return reply(200, '{"items":[]}');
  });
  const cursor = 'next/ab+c=';
  await listJobs(api, { assigned: 'me', view: 'day', cursor: null });
  await listJobs(api, { assigned: 'anyone', view: 'history', cursor });
  await listJobs(api, { assigned: 'me', q: 'A&B + C', cursor });
  const shared = { include: 'details', limit: '50' };
  const queries = requests.map(url => Object.fromEntries(url.searchParams));
  expect(queries).toEqual([
    { ...shared, assigned: 'me', view: 'day' },
    { ...shared, assigned: 'anyone', view: 'history', cursor },
    { ...shared, assigned: 'me', q: 'A&B + C', cursor },
  ]);
  const jobs = endpointCatalog.find(entry => entry.method === 'GET' && entry.path === '/v1/jobs');
  expect(requests.every(url => url.pathname === jobs?.path)).toBe(true);
  expect(new Set(queries.flatMap(Object.keys))).toEqual(new Set(jobs?.query));
});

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

it('retries a short sign-out rate limit with only the original token', async () => {
  jest.useFakeTimers();
  try {
    const seen: string[] = [];
    const { api, switchSession } = setup(async (_, init) => {
      seen.push((init.headers as Record<string, string>).Authorization!);
      return seen.length === 1 ? { ...reply(429), headers: new Headers({ 'Retry-After': '1' }) } : reply(204, '');
    });
    const result = signOut(api).then(() => true, () => false);
    switchSession();
    await jest.advanceTimersByTimeAsync(999);
    expect(seen).toEqual(['Bearer original']);
    await jest.advanceTimersByTimeAsync(1);
    expect(await result).toBe(true);
    expect(seen).toEqual(['Bearer original', 'Bearer original']);
  } finally {
    jest.useRealTimers();
  }
});

it.each([403, 429, 503])('does not loop on an HTTP %i without a short retry window during sign-out', async status => {
  const send = jest.fn(async () => reply(status));
  await expect(signOut(setup(send).api)).rejects.toMatchObject({ status });
  expect(send).toHaveBeenCalledTimes(1);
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
