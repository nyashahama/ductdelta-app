import { Platform } from 'react-native';

import { ApiClient } from './client';
import { createUpload, endpointCatalog, listJobs, prefetchLibrary, searchLibrary, signOut, startSession, updateFixRecord } from './endpoints';
import { ApiError, ContractError, NetworkError } from './errors';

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

it('only accepts offline parts with a matching page from this download', async () => {
  const page = { id: 'p', document_id: 'm', document_title: 'Manual', kind: 'parts', number: 6, image_url: '', text: '', warnings: [] };
  const part = { id: 'part', part_number: '003-420', description: 'Sensor', document_id: 'm', document_title: 'Manual', page_id: 'p', page_number: 6 };
  const answers = [undefined, [{ ...part, page_id: 'other' }], [{ ...part, page_number: 8 }],
    [{ ...part, document_id: 'other' }], [part]];
  const { api } = setup(async () => reply(200, JSON.stringify({ pages: [page], fault_codes: [], parts: answers.shift() })));
  const download = () => prefetchLibrary(api, ['unit']);
  // An older server still supplies usable pages and codes.
  await expect(download()).resolves.toMatchObject({ pages: [page], parts: [] });
  for (let i = 0; i < 3; i++) await expect(download()).rejects.toBeInstanceOf(ContractError);
  await expect(download()).resolves.toMatchObject({ parts: [part] });
});

it('shows manual results only for the requested model, including after a server change', async () => {
  const answers = [undefined, 'other', 'current', undefined];
  const { api } = setup(async () => reply(200, JSON.stringify({
    equipment_model_id: answers.shift(), hits: [], parts: [], fault_codes: [],
  })));
  const find = (model?: string) => searchLibrary(api, 'E7', model, null, new AbortController().signal);
  await expect(find('current')).rejects.toBeInstanceOf(ContractError);
  await expect(find('current')).rejects.toBeInstanceOf(ContractError);
  await expect(find('current')).resolves.toMatchObject({ hits: [] });
  await expect(find()).resolves.toMatchObject({ hits: [] });
});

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

const limited = (seconds = 1) => ({
  ...reply(429, '{"code":"rate_limited"}'), headers: new Headers({ 'Retry-After': String(seconds) }),
});

it('returns a refused upload slot to the sync engine for its own backoff', async () => {
  const send = jest.fn().mockResolvedValue(limited());
  await expect(createUpload(setup(send).api, { kind: 'audio', content_type: 'audio/mp4', bytes: 1024 }))
    .rejects.toMatchObject({ status: 429, retryAfterSeconds: 1 });
  expect(send).toHaveBeenCalledTimes(1);
});

describe('starting a diagnosis', () => {
  const session = { id: 'visit', job_id: 'job', expected_asset_id: 'unit', symptom: 'Noise', source: 'typed' as const };
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('keeps the session ID and original symptom through a brief rate limit', async () => {
    const send = jest.fn().mockResolvedValueOnce(limited()).mockResolvedValue(reply(409));
    const draft = { ...session };
    const result = expect(startSession(setup(send).api, draft)).rejects.toMatchObject({ status: 409 });
    await jest.advanceTimersByTimeAsync(500);
    draft.symptom = 'Different issue';
    await jest.advanceTimersByTimeAsync(500);
    await result;
    expect(send).toHaveBeenCalledTimes(2);
    for (const [, request] of send.mock.calls) expect(JSON.parse(request.body)).toEqual(session);
  });

  it('honours cancellation during the wait', async () => {
    const send = jest.fn().mockResolvedValue(limited());
    const controller = new AbortController();
    const result = expect(startSession(setup(send).api, session, controller.signal)).rejects.not.toBeInstanceOf(ApiError);
    await jest.advanceTimersByTimeAsync(500);
    controller.abort();
    await jest.advanceTimersByTimeAsync(3000);
    await result;
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not silently repeat a refused sync batch or sign-in', async () => {
    const send = jest.fn().mockResolvedValue(limited());
    const { api } = setup(send);
    for (const path of ['/v1/sync', '/v1/auth/email/start']) {
      const result = expect(api.request('POST', path, { body: { id: 'visit' } })).rejects.toMatchObject({ status: 429 });
      await jest.advanceTimersByTimeAsync(3000);
      await result;
    }
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('saving an edited report', () => {
  const body = { action: 'Secured mount', root_cause: 'Loose', fault_codes: [], parts_used: [], refrigerant: [] };
  const save = (api: ApiClient) => updateFixRecord(api, 'report', 4, 'edit', body);
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('waits for a brief refusal and keeps the precondition, key and edit on a conflict', async () => {
    const send = jest.fn().mockResolvedValueOnce(limited()).mockResolvedValue(reply(412, '{"code":"version_mismatch"}'));
    const result = expect(save(setup(send).api)).rejects.toMatchObject({ status: 412 });
    await jest.advanceTimersByTimeAsync(999);
    expect(send).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await result;
    expect(send).toHaveBeenCalledTimes(2);
    for (const [url, request] of send.mock.calls) {
      expect(url).toBe('https://api.test/v1/fix-records/report');
      expect(request).toMatchObject({
        method: 'PATCH', body: JSON.stringify(body),
        headers: { 'If-Match': '"4"', 'Idempotency-Key': 'edit', Authorization: 'Bearer original' },
      });
    }
  });

  it('does not replay the edit after another sign-in during the wait', async () => {
    const send = jest.fn().mockResolvedValue(limited());
    const { api, switchSession, unauthorized } = setup(send);
    const result = expect(save(api)).rejects.toMatchObject({ status: 401 });
    await jest.advanceTimersByTimeAsync(500);
    switchSession();
    await jest.advanceTimersByTimeAsync(500);
    await result;
    expect(send).toHaveBeenCalledTimes(1);
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it.each([limited(8), reply(403), reply(429), reply(503)])('leaves a $status refusal to the editor without a short wait', async response => {
    const send = jest.fn().mockResolvedValue(response);
    const result = expect(save(setup(send).api)).rejects.toMatchObject({ status: response.status });
    await jest.advanceTimersByTimeAsync(5000);
    await result;
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('private photo previews', () => {
  const path = '/v1/sessions/visit/events/issue/photos/1';
  const photo = { ...reply(200), headers: new Headers({ 'Content-Type': 'image/jpeg' }), blob: async () => new Blob() };

  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('keeps the same photo through two brief refusals and requests it privately each time', async () => {
    const send = jest.fn().mockResolvedValueOnce(limited()).mockResolvedValueOnce(limited()).mockResolvedValue(photo);
    const { api } = setup(send);
    const { signal } = new AbortController();
    const result = api.readPhoto(path, signal);
    await jest.advanceTimersByTimeAsync(999);
    expect(send).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(2000);
    expect(send).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBeInstanceOf(Blob);
    expect(send).toHaveBeenCalledTimes(3);
    for (const [url, init] of send.mock.calls) {
      expect(url).toBe('https://api.test' + path);
      expect(init).toMatchObject({ cache: 'no-store', redirect: 'error', signal,
        headers: { Authorization: 'Bearer original', Accept: 'image/jpeg, image/png' } });
    }
  });

  it.each(['dismiss', 'change login'])('stops reading the old visit on %s during backoff', async action => {
    const send = jest.fn().mockResolvedValueOnce(limited()).mockResolvedValue(photo);
    const { api, switchSession, unauthorized } = setup(send);
    const request = new AbortController();
    const result = expect(api.readPhoto(path, request.signal)).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(500);
    if (action === 'dismiss') request.abort();
    else switchSession();
    await jest.advanceTimersByTimeAsync(3000);
    await result;
    expect(send).toHaveBeenCalledTimes(1);
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it('returns control after the third brief refusal', async () => {
    const send = jest.fn().mockResolvedValue(limited());
    const result = expect(setup(send).api.readPhoto(path, new AbortController().signal))
      .rejects.toMatchObject({ status: 429, retryAfterSeconds: 1 });
    await jest.advanceTimersByTimeAsync(3000);
    await result;
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('checks the login again after a private image finishes downloading', async () => {
    const { api, switchSession, unauthorized } = setup(async () => ({
      ...photo, blob: async () => { switchSession(); return new Blob(); },
    }));
    await expect(api.readPhoto(path, new AbortController().signal)).rejects.toMatchObject({ status: 401 });
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it('handles a revoked photo session without another profile request', async () => {
    const send = jest.fn().mockResolvedValue(reply(401));
    const { api, unauthorized } = setup(send);
    await expect(api.readPhoto(path, new AbortController().signal)).rejects.toMatchObject({ status: 401 });
    expect(unauthorized).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([limited(8), reply(403), reply(503), reply(200, 'not an image')])(
    'leaves a longer refusal or invalid response for manual recovery ($status)', async response => {
      const send = jest.fn().mockResolvedValue(response);
      await expect(setup(send).api.readPhoto(path, new AbortController().signal)).rejects.toThrow();
      expect(send).toHaveBeenCalledTimes(1);
    },
  );
});

describe('when the phone browser is leaving a visit', () => {
  let paint: (() => void) | undefined;
  beforeEach(() => {
    paint = undefined;
    jest.replaceProperty(Platform, 'OS', 'web');
    jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(callback => {
      paint = () => callback(42);
      return 7;
    });
    jest.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
  });
  afterEach(() => { jest.restoreAllMocks(); });

  it.each([['GET', '/v1/jobs'], ['POST', '/v1/sync']] as const)(
    'starts %s %s only when the page renders again and never delays direct writes',
    async (method, path) => {
      const requests: string[] = [];
      const { api } = setup(async url => { requests.push(new URL(url).pathname); return reply(200); });
      const waiting = api.request(method, path);
      await api.request('POST', '/v1/auth/sign-out');
      expect(requests).toEqual(['/v1/auth/sign-out']);
      paint?.();
      await waiting;
      expect(requests).toEqual(['/v1/auth/sign-out', path]);
    }
  );

  it('leaves a queued batch on the phone if the account changes while waiting for a frame', async () => {
    const send = jest.fn(async () => reply(200));
    const { api, switchSession, unauthorized } = setup(send);
    const batch = api.request('POST', '/v1/sync', { body: { mutations: [] } });
    switchSession();
    paint?.();
    await expect(batch).rejects.toMatchObject({ status: 401 });
    expect(send).not.toHaveBeenCalled();
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it.each(['android', 'ios'] as const)('sends queued work on %s without waiting for a render', async os => {
    jest.replaceProperty(Platform, 'OS', os);
    const send = jest.fn(async () => reply(200));
    const { api } = setup(send);
    await api.request('POST', '/v1/sync');
    expect(send).toHaveBeenCalledTimes(1);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
  });

  it('settles a cancelled refresh even if the page never paints again', async () => {
    const send = jest.fn(async () => reply(200));
    const { api } = setup(send);
    const controller = new AbortController();
    const visit = api.request('GET', '/v1/jobs/example', { signal: controller.signal });
    controller.abort();
    await expect(visit).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(cancelAnimationFrame).toHaveBeenCalledWith(7);
  });

  it('never starts an earlier account check with the next account’s token', async () => {
    const send = jest.fn(async () => reply(200));
    const { api, switchSession, unauthorized } = setup(send);
    const profile = api.request('GET', '/v1/me');
    switchSession();
    paint?.();
    await expect(profile).rejects.toMatchObject({ status: 401 });
    expect(send).not.toHaveBeenCalled();
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it('includes a suspended tab in the deadline and cancels its pending frame', async () => {
    const send = jest.fn(async () => reply(200));
    const { api } = setup(send);
    await expect(api.request('GET', '/v1/jobs', { timeoutMs: 10 })).rejects.toMatchObject({ timedOut: true });
    expect(send).not.toHaveBeenCalled();
    expect(cancelAnimationFrame).toHaveBeenCalledWith(7);
  });
});
