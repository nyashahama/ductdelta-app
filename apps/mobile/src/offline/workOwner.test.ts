import { readRepairIndex, repairDraftKey } from '@/features/fix/repairDraftStore';
import { readReadingDraft, writeReadingDraft } from '@/features/session/readingDraftStore';

import { Cache } from './cache';
import { bindLegacyWork, cacheOwnerKey, hasWorkOnAnotherServer, prepare, wipeTenantData } from './database';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox } from './outbox';

let mockOrigin = '';
jest.mock('@/config', () => ({ get apiBaseUrl() { return mockOrigin; } }));

const live = 'https://service.example.test';
const preview = 'https://preview.example.test';
const user = 'dce8dcf6-b849-42db-8d6b-a6060fea2589';
const job = '29d74146-cacc-467e-84e9-af7dbda4a65e';

it.each(['queue', 'draft'])('recognises another server’s saved %s after cleanup until the original account clears it', async kind => {
  const db = nodeDatabase();
  const store = await prepare(db);
  mockOrigin = live;
  await new Cache(store, user).putMeta(cacheOwnerKey, user);
  expect(await hasWorkOnAnotherServer(store, preview)).toBe(false);
  if (kind === 'queue') {
    await new Outbox(store, user).enqueue({ id: job, resourceId: job, method: 'POST', path: '/v1/jobs', body: { id: job } });
  } else {
    await writeReadingDraft(store, user, 'visit', { cardSeq: 1, text: '14', unit: 'Pa' });
  }
  await wipeTenantData(store, null);
  expect(await hasWorkOnAnotherServer(store, live)).toBe(false);
  expect(await hasWorkOnAnotherServer(store, preview)).toBe(true);
  expect(await hasWorkOnAnotherServer(store, '')).toBe(false);
  await wipeTenantData(store, user, preview);
  expect(await hasWorkOnAnotherServer(store, preview)).toBe(true);
  await wipeTenantData(store, user, live);
  expect(await hasWorkOnAnotherServer(store, preview)).toBe(false);
  db.close();
});

it('keeps a verified account on another server from sending or deleting the same ID’s pending work', async () => {
  const db = nodeDatabase();
  async function open(origin: string) {
    mockOrigin = origin;
    const store = await prepare(db);
    const cache = new Cache(store, user);
    await cache.putMeta(cacheOwnerKey, user);
    return { store, cache, queue: new Outbox(store, user) };
  }
  const a = await open(live);
  await a.queue.enqueue({
    id: 'photo', resourceId: job, method: 'POST', path: '/v1/jobs', body: { image: 'local://one' },
    siteDraft: { kind: 'new', name: 'Saved location', address: null },
    attachments: [{ localRef: 'local://one', localUri: 'file:///one', contentType: 'image/jpeg', bytes: 100, kind: 'photo' }],
  });
  await writeReadingDraft(a.store, user, 'visit', { cardSeq: 3, text: '13', unit: 'Pa' });
  await a.cache.saveNewJobDraft({ id: job, fault: 'Saved issue', site: null });
  await a.cache.putMeta(repairDraftKey(user, 'job', job), { proposal: null });
  expect(await a.cache.draftCount()).toBe(4);
  // The old token was retired, shared read cache removed, and a code verified on the other server.
  await wipeTenantData(a.store, null);
  const b = await open(preview);
  expect(await b.queue.pending(20)).toEqual([]);
  expect(await b.queue.attachments(['photo'])).toEqual([]);
  expect(await b.queue.discard('photo')).toBeNull();
  expect(await b.cache.draftCount()).toBe(0);
  expect(await b.cache.newJobDraft()).toBeNull();
  expect(await b.cache.siteDrafts()).toEqual({});
  expect(await readRepairIndex(b.store, user)).toEqual({ job: {}, session: {} });
  expect(await readReadingDraft(b.cache, user, 'visit', 3)).toBeNull();
  await writeReadingDraft(b.store, user, 'visit', { cardSeq: 3, text: '25', unit: 'Pa' });
  await b.queue.enqueue({ id: 'own', resourceId: job, method: 'POST', path: '/v1/jobs', body: {} });
  expect((await wipeTenantData(b.store, user)).files).toEqual([]);

  const returned = await open(live);
  expect(await returned.queue.pending(20)).toMatchObject([{ id: 'photo' }]);
  expect(await returned.queue.attachments(['photo'])).toMatchObject([{ local_uri: 'file:///one' }]);
  expect(await returned.cache.draftCount()).toBe(4);
  expect(await returned.cache.newJobDraft()).toMatchObject({ fault: 'Saved issue' });
  expect(await returned.cache.siteDrafts()).toMatchObject({ [job]: { name: 'Saved location' } });
  expect(await readReadingDraft(returned.cache, user, 'visit', 3)).toMatchObject({ text: '13' });
  expect((await readRepairIndex(returned.store, user)).job[job]).toBe('manual');
  expect((await wipeTenantData(returned.store, user)).files).toEqual(['file:///one']);
  const other = await open(preview);
  expect(await other.cache.draftCount()).toBe(0);
  expect(await other.queue.all()).toEqual([]);
  db.close();
});

it('binds the old queue and drafts once to the original server, in one transaction', async () => {
  mockOrigin = '';
  const db = nodeDatabase();
  const store = await prepare(db);
  const cache = new Cache(store, user);
  await cache.putMeta(cacheOwnerKey, user);
  await writeReadingDraft(store, user, 'visit', { cardSeq: 3, text: '18', unit: 'Pa' });
  await new Outbox(store, user).enqueue({ id: 'waiting', resourceId: job, method: 'POST', path: '/v1/jobs', body: {} });
  await db.execAsync(`CREATE TRIGGER full BEFORE UPDATE OF key ON sync_meta
    WHEN OLD.key GLOB 'draft:*' BEGIN SELECT RAISE(ABORT, 'disk full'); END;`);
  await expect(bindLegacyWork(store, live)).rejects.toThrow('disk full');
  expect(await new Outbox(store, user).pending(1)).toMatchObject([{ id: 'waiting' }]);
  expect(await cache.draftCount()).toBe(1);
  await db.execAsync('DROP TRIGGER full');
  mockOrigin = preview;
  await bindLegacyWork(store, live);
  await bindLegacyWork(store, preview);
  expect(await new Outbox(store, user).pending(1)).toEqual([]);
  expect(await cache.draftCount()).toBe(0);
  mockOrigin = live;
  expect(await new Outbox(store, user).pending(1)).toMatchObject([{ id: 'waiting' }]);
  expect(await readReadingDraft(cache, user, 'visit', 3)).toMatchObject({ text: '18' });
  db.close();
});

it('can finish a confirmed sign-out after the build address changed, without clearing the new server', async () => {
  const db = nodeDatabase();
  const store = await prepare(db);
  const cache = new Cache(store, user);
  await cache.putMeta(cacheOwnerKey, user);
  const local = 'http://[::1]:40483';
  for (const origin of [local, live]) {
    mockOrigin = origin;
    await writeReadingDraft(store, user, 'visit', { cardSeq: 2, text: '10', unit: 'Pa' });
    await new Outbox(store, user).enqueue({ id: origin, resourceId: job, method: 'POST', path: '/v1/jobs', body: {} });
  }
  await wipeTenantData(store, user, local);
  await cache.putMeta(cacheOwnerKey, user);
  expect(await new Outbox(store, user).pending(2)).toMatchObject([{ id: live }]);
  expect(await cache.draftCount()).toBe(1);
  mockOrigin = local;
  expect(await new Outbox(store, user).pending(2)).toEqual([]);
  expect(await readReadingDraft(cache, user, 'visit', 2)).toBeNull();
  db.close();
});
