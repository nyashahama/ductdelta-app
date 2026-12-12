import { Cache, cacheOwnerKey } from '@/offline/cache';
import { prepare, wipeTenantData } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { discardReadingDraft, draftForCard, readingDraftKey, readReadingDraft, writeReadingDraft } from './readingDraftStore';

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

it('never opens a damaged saved value in the instrument', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta(cacheOwnerKey, 'tech');
  const draft = { cardSeq: 7, text: '8', unit: 'unknown', savedAt: '2026-12-11T10:00:00Z' };
  await cache.putMeta(readingDraftKey('tech', 's'), draft);
  await expect(readReadingDraft(cache, 'tech', 's')).rejects.toThrow();
  expect(await cache.draftCount()).toBe(1);
});

it('only discards the exact reading reviewed by the current owner', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta(cacheOwnerKey, 'tech');
  await writeReadingDraft(store, 'tech', 's', { cardSeq: 4, text: '3.5', unit: 'uF' });
  const old = (await readReadingDraft(cache, 'tech', 's'))!;
  await writeReadingDraft(store, 'tech', 's', { cardSeq: 7, text: '82', unit: 'Pa' });
  expect(await discardReadingDraft(store, 'tech', 's', old)).toBe(false);
  const latest = (await readReadingDraft(cache, 'tech', 's'))!;
  expect(latest.text).toBe('82');
  await wipeTenantData(store, null);
  await new Cache(store, 'other').putMeta(cacheOwnerKey, 'other');
  expect(await discardReadingDraft(store, 'tech', 's', latest)).toBe(false);
  await wipeTenantData(store, null);
  await cache.putMeta(cacheOwnerKey, 'tech');
  expect(await cache.draftCount()).toBe(1);
  expect(await discardReadingDraft(store, 'tech', 's', latest)).toBe(true);
  expect(await cache.draftCount()).toBe(0);
});
