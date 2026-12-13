import { QueryClient } from '@tanstack/react-query';

import { WorkdayJobSchema } from '@/api/schemas';
import { Cache, cacheOwnerKey } from '@/offline/cache';
import { prepare } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { saveJobPage } from './jobPage';

const job = { id: 'j', assigned_to: 'tech', status: 'open' as const, version: 1, asset_id: 'u', opened_at: '2026-12-01T09:00:00Z' };
const asset = { id: 'u', site_id: 'site', site_name: 'Kitchen', manufacturer_text: 'Aurora', model_text: 'ARC-48', has_manuals: true, version: 1 };
const expanded = { ...job, asset, session: null, fix_record_id: null, fix_record_ids: [] };

async function setup() {
  const db = nodeDatabase();
  const cache = new Cache(await prepare(db), 'tech');
  await cache.putMeta(cacheOwnerKey, 'tech');
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  return { cache, client, db };
}

it('accepts compact pages from an older server and checks the expanded links against the job', () => {
  const details = { asset, session: null, fix_record_id: null, fix_record_ids: [] };
  expect(WorkdayJobSchema.parse(job)).toEqual(job);
  expect(WorkdayJobSchema.parse({ ...job, details })).toEqual(expanded);
  expect(WorkdayJobSchema.safeParse({ ...job, details: { ...details, asset: { ...asset, id: 'wrong' } } }).success).toBe(false);
  expect(WorkdayJobSchema.safeParse({ ...job, details: { ...details, session: {
    id: 's', job_id: 'wrong', status: 'active', created_at: job.opened_at,
  } } }).success).toBe(false);
  expect(WorkdayJobSchema.safeParse({ ...job, details: { ...details, fix_record_id: 'f' } }).success).toBe(false);
});

it('saves every expanded visit for a full page and primes its detail read without treating a summary as complete', async () => {
  const { cache, client } = await setup();
  const items = Array.from({ length: 50 }, (_, i) => ({ ...expanded, id: 'j' + i }));
  const signal = new AbortController().signal;
  await saveJobPage(cache, client, { scope: 'me', storageKey: 'jobs:me' }, { items, next_cursor: 'later' }, Date.now(), signal);
  expect(await cache.getDoc('jobs:me')).toMatchObject({ next_cursor: 'later' });
  const saved = await cache.savedJobPage('jobs:me');
  expect(saved?.items[49]).toMatchObject({ asset, fix_record_ids: [] });
  expect(saved?._offline?.savedAt).toBeDefined();
  expect(await cache.get('cached_jobs', 'j49')).toMatchObject({ asset, fix_record_ids: [] });
  expect(client.getQueryData(['job', 'j49'])).toEqual(items[49]);
  await saveJobPage(cache, client, { scope: 'me', storageKey: 'jobs:me:later' }, { items: [job] }, Date.now(), signal);
  expect(await cache.get('cached_jobs', job.id)).toBeNull();
  expect(client.getQueryData(['job', job.id])).toBeUndefined();
});

it('keeps a newer visit when a slow search or list request finishes after a repair', async () => {
  const { cache, client } = await setup();
  const recent = { ...expanded, status: 'closed' as const, version: 2, fix_record_id: 'repair', fix_record_ids: ['repair'] };
  const signal = new AbortController().signal;
  await saveJobPage(cache, client, { scope: 'anyone' }, { items: [recent] }, Date.now(), signal);
  await saveJobPage(cache, client, { scope: 'me', storageKey: 'jobs:me' }, { items: [expanded] }, Date.now(), signal);
  expect(await cache.get('cached_jobs', job.id)).toMatchObject(recent);
  expect(client.getQueryData(['job', job.id])).toMatchObject(recent);
  const old = { ...expanded, version: 2 };
  await saveJobPage(cache, client, { scope: 'anyone' }, { items: [old] }, Date.now() - 10_000, signal);
  expect(await cache.get('cached_jobs', job.id)).toMatchObject(recent);
  expect(client.getQueryData(['job', job.id])).toMatchObject(recent);
});

it('ignores a cancelled read and a page received after an account switch', async () => {
  const { cache, client } = await setup();
  const ac = new AbortController();
  ac.abort();
  await saveJobPage(cache, client, { scope: 'me', storageKey: 'jobs:me' }, { items: [expanded] }, Date.now(), ac.signal);
  expect(await cache.getDoc('jobs:me')).toBeNull();
  await cache.putDoc('jobs:anyone', { items: [job] });
  await cache.putMeta(cacheOwnerKey, 'other');
  expect(await cache.savedJobPage('jobs:anyone')).toBeNull();
  await saveJobPage(cache, client, { scope: 'me', storageKey: 'jobs:me' }, { items: [expanded] }, Date.now(), new AbortController().signal);
  expect(await cache.getDoc('jobs:me')).toBeNull();
  expect(await cache.get('cached_jobs', job.id)).toBeNull();
  expect(client.getQueryData(['job', job.id])).toBeUndefined();
});
