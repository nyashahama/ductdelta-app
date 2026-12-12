import { QueryClient } from '@tanstack/react-query';

import { ApiError, ContractError, NetworkError } from '@/api/errors';

import { Cache, cacheOwnerKey } from './cache';
import { prepare } from './database';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox } from './outbox';
import { readVisit } from './visitRead';

const job = { id: 'j', status: 'open', assigned_to: 'tech', version: 1, opened_at: '2026-01-10T10:00:00Z' };
const other = { ...job, id: 'other' };
const page = { items: [job, other], next_cursor: 'next' };
const offline = async () => { throw new NetworkError('Offline'); };

async function setup() {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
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
  return { cache, client, outbox };
}

it.each([403, 404, 410])('removes a visit refused with %d from every saved list, keeping pending work', async status => {
  const { cache, client, outbox } = await setup();
  const session = { id: 's', job_id: job.id };
  const fix = { id: 'f', job_id: job.id };
  await cache.put('cached_sessions', session.id, session);
  await cache.putDoc('fix:f', fix);
  client.setQueryData(['session', 's'], session);
  client.setQueryData(['fix-record', 'f'], fix);
  await outbox.enqueue({ id: 'update', resourceId: 'j', method: 'PATCH', path: '/v1/jobs/j', body: {} });
  await cache.putMeta('draft:tech:repair:job:j', { notes: 'Work in progress' });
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
  expect(await cache.getMeta('draft:tech:repair:job:j')).toEqual({ notes: 'Work in progress' });
  expect(await outbox.get('update')).toMatchObject({ resource_id: 'j', status: 'pending' });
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
