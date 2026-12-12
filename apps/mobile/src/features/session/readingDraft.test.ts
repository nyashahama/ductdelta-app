import { Cache, cacheOwnerKey } from '@/offline/cache';
import { prepare, wipeTenantData } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { draftForCard, readReadingDraft, writeReadingDraft } from './readingDraftStore';

it('keeps an unfinished reading for the same session and card across store instances', async () => {
  const db = nodeDatabase();
  const store = await prepare(db);
  await new Cache(store, 'tech').putMeta(cacheOwnerKey, 'tech');
  const draft = { cardSeq: 4, text: '165.', unit: 'Pa' as const };
  await writeReadingDraft(store, 'tech', 'first', draft);
  const restored = await readReadingDraft(new Cache(await prepare(db), 'tech'), 'tech', 'first');
  expect(draftForCard(restored, 4)).toMatchObject({ ...draft, savedAt: expect.any(String) });
  expect(draftForCard(restored, 5)).toBeNull();
  expect(await readReadingDraft(new Cache(store, 'tech'), 'tech', 'second')).toBeNull();
  await writeReadingDraft(store, 'tech', 'first', null);
  expect(await readReadingDraft(new Cache(store, 'tech'), 'tech', 'first')).toBeNull();
});

it('rejects a late write after the signed-in owner leaves the device', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta(cacheOwnerKey, 'next-tech');
  expect(await writeReadingDraft(store, 'tech', 'first', { cardSeq: 4, text: '165', unit: 'Pa' })).toBe(false);
  expect(await readReadingDraft(cache, 'tech', 'first')).toBeNull();
  await writeReadingDraft(store, 'next-tech', 'first', { cardSeq: 4, text: '75', unit: 'Pa' });
  expect(await readReadingDraft(cache, 'tech', 'first')).toBeNull();
  expect(await readReadingDraft(cache, 'next-tech', 'first')).toBeNull();
  const next = new Cache(store, 'next-tech');
  expect(await readReadingDraft(next, 'next-tech', 'first')).toMatchObject({ text: '75' });
  await wipeTenantData(store, 'next-tech');
  await next.putMeta(cacheOwnerKey, 'next-tech');
  expect(await readReadingDraft(next, 'next-tech', 'first')).toBeNull();
});
