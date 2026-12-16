import { isCancelledError, QueryClient, QueryObserver } from '@tanstack/react-query';

import { ApiError, ContractError, NetworkError } from '@/api/errors';
import { repairDraftKey } from '@/features/fix/repairDraftStore';
import { saveJobPage } from '@/features/jobs/jobPage';

import { browserRemovals } from './browserRemovals';
import { Cache, cacheOwnerKey } from './cache';
import { prepare } from './database';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox } from './outbox';
import { RefusalLog } from './refusalLog';
import { readVisit } from './visitRead';

const job = { id: 'j', status: 'open' as const, assigned_to: 'tech', version: 1, opened_at: '2026-01-10T10:00:00Z' };
const other = { ...job, id: 'other' };
const page = { items: [job, other], next_cursor: 'next' };
const offline = async () => { throw new NetworkError('Offline'); };

async function setup(refusals?: RefusalLog) {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech', refusals);
  await cache.putMeta(cacheOwnerKey, 'tech');
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  await cache.put('cached_jobs', job.id, job);
  await cache.put('cached_jobs', other.id, other);
  await cache.putDoc('jobs:me', page);
  await cache.putDoc('jobs:anyone:earlier', page);
  for (const key of [['jobs', 'me'], ['job-search', 'tech', 'me', 'filter']]) {
    client.setQueryData(key, { pages: [page], pageParams: [null] });
  }
  client.setQueryData(['saved-visits', 'tech', 'me'], page.items);
  client.setQueryData(['job', job.id], job);
  const outbox = new Outbox(store, 'tech');
  return { cache, client, outbox, store };
}

function browserSite() {
  const values = new Map([['dd.profile', 'Keep this']]);
  const site = {
    get length() { return values.size; },
    key: (index: number) => [...values.keys()][index] ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  return { site, values };
}

it('recovers withdrawn access in a browser with no synchronous SQLite worker', async () => {
  const { site, values } = browserSite();
  const previous = { getAllKeysAsync: async () => [], removeItemAsync: jest.fn() };
  const open = () => new RefusalLog(browserRemovals(previous, () => site), jest.fn());
  const first = open();
  const { store, cache } = await setup(first);
  first.remember('tech', ['job', job.id], Date.now());
  // The server refusal arrived but the browser closed before the removal transaction.
  expect(values.size).toBe(2);
  await open().recover(store);
  expect(await cache.get('cached_jobs', job.id)).toBeNull();
  expect(await cache.get('cached_jobs', other.id)).toMatchObject(other);
  expect(values).toEqual(new Map([['dd.profile', 'Keep this']]));
});

it('never drops an older browser removal if moving it to site storage fails', async () => {
  const { site, values } = browserSite();
  const keys = new Set([JSON.stringify(['tech', 'job', job.id, Date.now() + 60_000])]);
  const previous = {
    getAllKeysAsync: async () => [...keys],
    removeItemAsync: async (key: string) => keys.delete(key),
  };
  const { store, cache } = await setup();
  const open = () => new RefusalLog(browserRemovals(previous, () => site), jest.fn());
  jest.spyOn(site, 'setItem').mockImplementationOnce(() => { throw new Error('No space'); });
  await expect(open().recover(store)).rejects.toThrow('No space');
  expect(keys.size).toBe(1);
  await open().recover(store);
  expect(keys.size).toBe(0);
  expect(await cache.get('cached_jobs', job.id)).toBeNull();
  expect(values).toEqual(new Map([['dd.profile', 'Keep this']]));
});

function deviceStorage() {
  const keys = new Set<string>();
  return {
    setItemSync: (key: string) => { keys.add(key); },
    getAllKeysAsync: async () => [...keys],
    removeItemSync: (key: string) => keys.delete(key),
  };
}

it('finishes a refused transcript removal before reading offline after an interrupted write', async () => {
  const storage = deviceStorage();
  const failed = jest.fn();
  const { cache, client, store } = await setup(new RefusalLog(storage, failed));
  const text = 'Do not keep this note';
  const session = { id: 's', job_id: job.id, events: [{ text }] };
  await cache.put('cached_sessions', session.id, session);
  const answers = [{ reply: 'Check with your lead' }];
  await cache.putReplies('s', job.id, answers, new AbortController().signal);
  expect(await cache.getDoc('replies:s')).toMatchObject({ replies: answers });
  await cache.putDoc('fix:f', { id: 'f', job_id: job.id });
  const refused = new ApiError(403, null);
  jest.spyOn(cache, 'forgetVisit').mockRejectedValueOnce(new Error('Stopped before the SQLite commit'));
  await expect(readVisit(cache, client, ['session', 's'], async () => { throw refused; })).rejects.toBe(refused);
  expect(failed).toHaveBeenCalledTimes(1);
  const pending = await storage.getAllKeysAsync();
  expect(pending).toHaveLength(1);
  expect(pending[0]).not.toContain(text);
  await new RefusalLog(storage, failed).recover(store);
  const reopened = new Cache(store, 'tech');
  await expect(readVisit(reopened, client, ['session', 's'], offline)).rejects.toBeInstanceOf(NetworkError);
  expect(await reopened.getDoc('replies:s')).toBeNull();
  await cache.putReplies('s', job.id, answers, new AbortController().signal);
  expect(await reopened.getDoc('replies:s')).toBeNull();
  expect(await reopened.getDoc('fix:f')).toMatchObject({ id: 'f' });
  expect(await reopened.get('cached_jobs', job.id)).toMatchObject(job);
  expect(await storage.getAllKeysAsync()).toHaveLength(0);
});

it('recovers a refused reply removal without losing a visit or writing to a different job', async () => {
  const storage = deviceStorage();
  const log = new RefusalLog(storage, jest.fn());
  const { cache, store } = await setup(log);
  const signal = new AbortController().signal;
  const answers = [{ reply: 'Use the latest document' }];
  await cache.put('cached_sessions', 's', { id: 's', job_id: job.id });
  await cache.putReplies('s', other.id, answers, signal);
  expect(await cache.getDoc('replies:s')).toBeNull();
  await cache.putReplies('s', job.id, answers, signal);
  expect(await cache.getDoc('replies:s')).toMatchObject({ replies: answers });
  log.remember('tech', ['replies', 's'], Date.now());
  await new RefusalLog(storage, jest.fn()).recover(store);
  expect(await cache.getDoc('replies:s')).toBeNull();
  expect(await cache.get('cached_sessions', 's')).toMatchObject({ id: 's' });
  expect(await storage.getAllKeysAsync()).toHaveLength(0);
});

it('finishes removing a refused workday after restart without losing other work', async () => {
  const storage = deviceStorage();
  const failed = jest.fn();
  const { cache, store } = await setup(new RefusalLog(storage, failed));
  await cache.putDoc('jobs:me:next', page);
  await cache.putMeta(repairDraftKey('tech', 'job', job.id), { notes: 'Keep this' });
  await store.db.execAsync(`CREATE TRIGGER interrupt BEFORE DELETE ON sync_meta
    BEGIN SELECT RAISE(ABORT, 'power lost'); END`);
  await expect(cache.forgetJobPages('me')).rejects.toThrow('power lost');
  await store.db.execAsync('DROP TRIGGER interrupt');
  await new RefusalLog(storage, failed).recover(store);
  const reopened = new Cache(store, 'tech');
  expect(await reopened.savedJobPage('jobs:me')).toBeNull();
  expect(await reopened.savedJobPage('jobs:me:next')).toBeNull();
  expect(failed).toHaveBeenCalledTimes(1);
  expect(await reopened.savedJobPage('jobs:anyone:earlier')).toMatchObject(page);
  expect(await reopened.get('cached_jobs', job.id)).toMatchObject(job);
  expect(await reopened.getMeta(repairDraftKey('tech', 'job', job.id))).toEqual({ notes: 'Keep this' });
  expect(await storage.getAllKeysAsync()).toHaveLength(0);
});

it('finishes removing a refused manual page, its scan and its links before reopening', async () => {
  const storage = deviceStorage();
  const failed = jest.fn();
  const { cache, store } = await setup(new RefusalLog(storage, failed));
  const source = {
    id: 'p', document_id: 'manual', document_title: 'Field manual', number: 1, kind: 'procedure' as const,
    text: 'Private instructions', image_url: 'https://example.test/1.png', warnings: [],
  };
  const code = {
    id: 'fault', page_id: 'p', document_id: 'manual', document_title: 'Field manual', page_number: 1,
    meaning: 'Fan stopped', code: 'E7', probable_causes: [],
  };
  await cache.putLibrary('tech', 'model', [source, { ...source, id: 'other', number: 2 }], [code]);
  await cache.setPageImage('p', 'file:///one.png', 32);
  await store.db.execAsync(`CREATE TRIGGER interrupt BEFORE DELETE ON cached_pages
    BEGIN SELECT RAISE(ABORT, 'power lost'); END`);
  await expect(cache.forgetPage('p')).rejects.toThrow('power lost');
  expect((await storage.getAllKeysAsync()).join()).not.toContain(source.text);
  await store.db.execAsync('DROP TRIGGER interrupt');
  const removed = await new RefusalLog(storage, failed).recover(store);
  const reopened = new Cache(store, 'tech');
  expect(await reopened.page('p')).toBeNull();
  expect(removed).toEqual(['file:///one.png']);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(await reopened.savedFaultCodes('model')).toEqual([]);
  expect(await reopened.page('other')).toMatchObject({ number: 2 });
  expect(await storage.getAllKeysAsync()).toHaveLength(0);
});

it('keeps newer receipts and a different account intact when recovering a refusal', async () => {
  const storage = deviceStorage();
  const log = new RefusalLog(storage, jest.fn());
  const { cache, store } = await setup(log);
  log.remember('tech', ['job', job.id], Date.now() - 60_000);
  log.remember('somebody-else', ['job', other.id], Date.now());
  await log.recover(store);
  expect(await cache.get('cached_jobs', job.id)).toMatchObject(job);
  expect(await cache.get('cached_jobs', other.id)).toMatchObject(other);
  expect(await storage.getAllKeysAsync()).toHaveLength(0);
});

it('keeps the refused visit out of a storage retry when neither write initially succeeds', async () => {
  const storage = deviceStorage();
  jest.spyOn(storage, 'setItemSync').mockImplementationOnce(() => { throw new Error('Storage full'); });
  const failed = jest.fn();
  const log = new RefusalLog(storage, failed);
  const { cache, client, store } = await setup(log);
  jest.spyOn(cache, 'forgetVisit').mockRejectedValueOnce(new Error('Storage full'));
  const denied = new ApiError(410, null);
  await expect(readVisit(cache, client, ['job', job.id], async () => { throw denied; })).rejects.toBe(denied);
  expect(failed).toHaveBeenCalledTimes(1);
  await log.recover(store);
  expect(await cache.get('cached_jobs', job.id)).toBeNull();
  expect(await cache.savedJobPage('jobs:me')).toMatchObject({ items: [other] });
});

it.each([403, 404, 410])('removes a visit refused with %d from every saved list, keeping pending work', async status => {
  const { cache, client, outbox } = await setup();
  const session = { id: 's', job_id: job.id };
  const fix = { id: 'f', job_id: job.id };
  await cache.put('cached_sessions', session.id, session);
  await cache.putDoc('fix:f', fix);
  client.setQueryData(['session', 's'], session);
  client.setQueryData(['fix-record', 'f'], fix);
  await outbox.enqueue({ id: 'update', resourceId: 'j', method: 'PATCH', path: '/v1/jobs/j', body: {} });
  await cache.putMeta(repairDraftKey('tech', 'job', 'j'), { notes: 'Work in progress' });
  const refused = new ApiError(status, null);
  await expect(readVisit(cache, client, ['job', 'j'], async () => { throw refused; })).rejects.toBe(refused);
  for (const [kind, id] of [['job', 'j'], ['session', 's'], ['fix-record', 'f']] as const) {
    expect(client.getQueryData([kind, id])).toBeFalsy();
    await expect(readVisit(cache, client, [kind, id], offline)).rejects.toBeInstanceOf(NetworkError);
  }
  const remaining = { items: [other], next_cursor: 'next' };
  for (const pageKey of ['jobs:me', 'jobs:anyone:earlier']) {
    expect(await cache.savedJobPage(pageKey)).toMatchObject(remaining);
  }
  for (const key of [['jobs', 'me'], ['job-search', 'tech', 'me', 'filter']]) {
    expect(client.getQueryData(key)).toEqual({ pages: [remaining], pageParams: [null] });
  }
  expect(client.getQueryData(['saved-visits', 'tech', 'me'])).toEqual([other]);
  expect(await cache.getMeta(repairDraftKey('tech', 'job', 'j'))).toEqual({ notes: 'Work in progress' });
  expect(await outbox.get('update')).toMatchObject({ resource_id: 'j', status: 'pending' });
});

it.each(['jobs', 'job-search'])('does not restore a refused job from a late %s response', async kind => {
  const { cache, client } = await setup();
  const key = [kind, 'me'];
  const list = { items: [{ ...job, fix_record_ids: [] }, other] };
  client.setQueryData(key, { pages: [page], pageParams: [null] });
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let applied!: Promise<unknown>;
  const request = client.fetchInfiniteQuery({
    queryKey: key, initialPageParam: null, getNextPageParam: () => undefined,
    queryFn: async ({ signal }) => {
      const startedAt = Date.now();
      await delayed;
      applied = saveJobPage(cache, client, { scope: 'me', storageKey: 'jobs:me' }, list, startedAt, signal);
      await applied;
      return list;
    },
  }).catch(error => {
    if (!isCancelledError(error)) throw error;
  });
  expect(client.isFetching({ queryKey: key })).toBe(1);
  const refused = new ApiError(403, null);
  await expect(readVisit(cache, client, ['job', 'j'], async () => { throw refused; })).rejects.toBe(refused);
  release();
  await request;
  await applied;
  expect(await cache.get('cached_jobs', job.id)).toBeNull();
  expect((await cache.savedJobPage('jobs:me'))?.items.map(item => item.id)).toEqual([other.id]);
  expect(client.getQueryData(['job', job.id])).toBeFalsy();
  expect(client.getQueryData(key)).toMatchObject({ pages: [{ items: [other] }] });
});

it.each([['session', 's'], ['fix-record', 'f']] as const)('drops an earlier %s response after its job was refused', async (kind, id) => {
  const { cache, client } = await setup();
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const key = [kind, id] as const;
  let processed!: Promise<unknown>;
  const read = client.fetchQuery({
    queryKey: key,
    retry: false,
    queryFn: ({ signal }) => {
      const result = readVisit(cache, client, key, async () => {
        await delayed;
        return { id, job_id: job.id };
      }, signal);
      processed = result;
      return result;
    },
  }).catch(error => {
    if (!isCancelledError(error)) throw error;
  });
  const refused = new ApiError(403, null);
  await expect(readVisit(cache, client, ['job', job.id], async () => { throw refused; })).rejects.toBe(refused);
  release();
  await read;
  await processed;
  expect(client.getQueryData(key)).toBeFalsy();
  await expect(readVisit(cache, client, key, offline)).rejects.toBeInstanceOf(NetworkError);
});

it('refreshes an interrupted workday and leaves an unrelated visit in flight', async () => {
  const { cache, client } = await setup();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const key = ['jobs', 'me'];
  const refresh = jest.fn().mockImplementationOnce(async () => {
    await hold;
    return { pages: [page], pageParams: [null] };
  }).mockResolvedValue({ pages: [{ items: [other] }], pageParams: [null] });
  const observer = new QueryObserver(client, { queryKey: key, queryFn: refresh });
  const unsubscribe = observer.subscribe(() => undefined);
  const unrelated = ['session', 'second'];
  client.setQueryData(unrelated, { id: 'second', job_id: other.id });
  const active = client.fetchQuery({ queryKey: unrelated, queryFn: async () => {
    await hold;
    return { id: 'second', job_id: other.id, step_count: 5 };
  } });
  try {
    await expect(readVisit(cache, client, ['job', job.id], async () => { throw new ApiError(403, null); }))
      .rejects.toBeInstanceOf(ApiError);
    release();
    await expect(active).resolves.toMatchObject({ step_count: 5 });
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(client.getQueryData(key)).toMatchObject({ pages: [{ items: [other] }] });
  } finally {
    release();
    unsubscribe();
  }
});

it.each([['session', 's'], ['fix-record', 'f']] as const)('withdraws a refused %s without deleting its accessible job', async (kind, id) => {
  const { cache, client } = await setup();
  await readVisit(cache, client, [kind, id], async () => ({ id, job_id: job.id }));
  await expect(readVisit(cache, client, [kind, id], async () => { throw new ApiError(403, null); })).rejects.toBeInstanceOf(ApiError);
  await expect(readVisit(cache, client, [kind, id], offline)).rejects.toBeInstanceOf(NetworkError);
  expect(await cache.get('cached_jobs', 'j')).toMatchObject(job);
});

it('keeps a saved visit on temporary failures and refuses to substitute another record', async () => {
  const { cache, client } = await setup();
  await expect(readVisit(cache, client, ['job', 'j'], async () => { throw new ApiError(503, null); })).rejects.toBeInstanceOf(ApiError);
  await expect(readVisit(cache, client, ['job', 'j'], async () => other)).rejects.toBeInstanceOf(ContractError);
  expect(await readVisit(cache, client, ['job', 'j'], offline)).toMatchObject(job);
});

it('does not erase a newer receipt or cross the account boundary on a late refusal', async () => {
  const { cache, client } = await setup();
  const newer = { ...job, version: 2 };
  const earlier = jest.spyOn(Date, 'now').mockReturnValue(Date.now() - 60_000);
  try {
    await expect(readVisit(cache, client, ['job', 'j'], async () => {
      await cache.put('cached_jobs', 'j', newer);
      client.setQueryData(['job', 'j'], newer);
      throw new ApiError(404, null);
    })).rejects.toBeInstanceOf(ApiError);
  } finally {
    earlier.mockRestore();
  }
  expect(await cache.get('cached_jobs', 'j')).toMatchObject(newer);
  await cache.putMeta(cacheOwnerKey, 'next');
  await expect(readVisit(cache, client, ['job', 'j'], async () => { throw new ApiError(403, null); })).rejects.toBeInstanceOf(ApiError);
  expect(client.getQueryData(['job', 'j'])).toEqual(newer);
  await cache.putMeta(cacheOwnerKey, 'tech');
  expect(await cache.get('cached_jobs', 'j')).toMatchObject(newer);
});
