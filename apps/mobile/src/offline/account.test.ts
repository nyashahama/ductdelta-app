import { apiBaseUrl } from '@/config';
import { readReadingDraft, writeReadingDraft } from '@/features/session/readingDraftStore';

import { Cache } from './cache';
import { bindLegacyWork, cacheOwnerKey, prepare, wipeTenantData } from './database';
import { migrations } from './migrations';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox } from './outbox';

it('isolates unsent work, rejected changes and files across expiry, account changes and explicit sign-out', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'first');
  await cache.putMeta(cacheOwnerKey, 'first');
  const first = new Outbox(store, 'first');
  const second = new Outbox(store, 'second');
  await first.enqueue({
    id: 'photo', resourceId: 'job', method: 'POST', path: '/v1/jobs', body: { image: 'local://one' },
    attachments: [{ localRef: 'local://one', localUri: 'file:///one', contentType: 'image/jpeg', bytes: 100, kind: 'photo' }],
  });
  await first.enqueue({ id: 'change', resourceId: 'job', method: 'PATCH', path: '/v1/jobs/job', body: {} });
  await first.needsAttention('change', 409, null, 'Review the version');
  await first.markSyncing(['photo']);
  await writeReadingDraft(store, 'first', 'visit', { cardSeq: 3, text: '10', unit: 'Pa' });
  await cache.putDoc('jobs:me', { items: ['mine'] });

  const released = await wipeTenantData(store, null);
  expect(released.files).toEqual([]);
  await cache.putMeta(cacheOwnerKey, 'second');
  await second.recover();
  expect(await second.status()).toEqual({ pending: 0, needsAttention: 0, lastSyncedAt: null });
  expect(await second.all()).toEqual([]);
  expect(await second.pending(25)).toEqual([]);
  expect(await second.attachments(['photo'])).toEqual([]);
  expect(await second.rows(['photo'])).toEqual([]);
  expect(await second.get('change')).toBeNull();
  expect(await second.discard('photo')).toBeNull();
  await second.retry('change');
  const other = new Cache(store, 'second');
  expect(await other.draftCount()).toBe(0);
  expect(await other.getDoc('jobs:me')).toBeNull();
  expect(await readReadingDraft(other, 'second', 'visit', 3)).toBeNull();
  await writeReadingDraft(store, 'second', 'visit', { cardSeq: 3, text: '20', unit: 'Pa' });
  await second.enqueue({ id: 'own', resourceId: 'two', method: 'POST', path: '/v1/jobs', body: {} });
  await wipeTenantData(store, 'second');
  expect(await second.all()).toEqual([]);
  expect(await readReadingDraft(other, 'second', 'visit', 3)).toBeNull();

  await cache.putMeta(cacheOwnerKey, 'first');
  expect(await first.get('photo')).toMatchObject({ status: 'syncing' });
  await first.recover();
  expect(await first.status()).toEqual({ pending: 1, needsAttention: 1, lastSyncedAt: null });
  expect(await first.attachments(['photo'])).toMatchObject([{ local_uri: 'file:///one' }]);
  expect(await cache.draftCount()).toBe(1);
  expect(await readReadingDraft(cache, 'first', 'visit', 3)).toMatchObject({ text: '10' });
  expect((await wipeTenantData(store, 'first')).files).toEqual(['file:///one']);
  expect(await first.all()).toEqual([]);
  expect(await readReadingDraft(cache, 'first', 'visit', 3)).toBeNull();
});

it('migrates an existing queue to its recorded owner before anyone else can replay it', async () => {
  const db = nodeDatabase();
  await db.execAsync(migrations[0]! + migrations[1]! + 'PRAGMA user_version = 2;');
  await db.runAsync('INSERT INTO sync_meta VALUES (?, ?)', [cacheOwnerKey, JSON.stringify('first')]);
  await db.execAsync(`INSERT INTO outbox_mutations (id, resource_id, method, path, body_json, created_at)
                      VALUES ('new', 'job', 'POST', '/v1/jobs', '{}', '2026-01-01')`);
  const store = await prepare(db);
  await bindLegacyWork(store, apiBaseUrl);
  expect(await new Outbox(store, 'first').pending(1)).toMatchObject([{ id: 'new' }]);
  expect(await new Outbox(store, 'another').pending(1)).toEqual([]);
  expect(await new Outbox(store, null).all()).toEqual([]);
});
