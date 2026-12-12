import { Cache, cacheOwnerKey } from '@/offline/cache';
import { prepare, wipeTenantData } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { discardReadingDraft, draftForCard, readingDraftKey, readReadingDraft, writeReadingDraft } from './readingDraftStore';

it('keeps an unfinished reading for the same session and card across store instances', async () => {
  const db = nodeDatabase();
  const store = await prepare(db);
  await new Cache(store, 'tech').putMeta(cacheOwnerKey, 'tech');
  const draft = { cardSeq: 4, text: '165.', unit: 'Pa' as const };
  const written = await writeReadingDraft(store, 'tech', 'first', draft);
  const restored = await readReadingDraft(new Cache(await prepare(db), 'tech'), 'tech', 'first', 4);
  expect(draftForCard(restored, 4)).toMatchObject({ ...draft, savedAt: expect.any(String) });
  expect(written).toEqual(restored);
  expect(draftForCard(restored, 5)).toBeNull();
  expect(await readReadingDraft(new Cache(store, 'tech'), 'tech', 'second', 4)).toBeNull();
  expect(await writeReadingDraft(store, 'tech', 'first', { ...draft, text: '' })).toBeNull();
  expect(await readReadingDraft(new Cache(store, 'tech'), 'tech', 'first', 4)).toBeNull();
});

it('rejects a late write after the signed-in owner leaves the device', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta(cacheOwnerKey, 'next-tech');
  expect(await writeReadingDraft(store, 'tech', 'first', { cardSeq: 4, text: '165', unit: 'Pa' })).toBe(false);
  expect(await readReadingDraft(cache, 'tech', 'first', 4)).toBeNull();
  await writeReadingDraft(store, 'next-tech', 'first', { cardSeq: 4, text: '75', unit: 'Pa' });
  expect(await readReadingDraft(cache, 'tech', 'first', 4)).toBeNull();
  expect(await readReadingDraft(cache, 'next-tech', 'first', 4)).toBeNull();
  const next = new Cache(store, 'next-tech');
  expect(await readReadingDraft(next, 'next-tech', 'first', 4)).toMatchObject({ text: '75' });
  await wipeTenantData(store, 'next-tech');
  await next.putMeta(cacheOwnerKey, 'next-tech');
  expect(await readReadingDraft(next, 'next-tech', 'first', 4)).toBeNull();
});

it('never opens a damaged saved value in the instrument', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta(cacheOwnerKey, 'tech');
  const draft = { cardSeq: 7, text: '8', unit: 'unknown', savedAt: '2026-12-11T10:00:00Z' };
  await cache.putMeta(readingDraftKey('tech', 's'), draft);
  await expect(readReadingDraft(cache, 'tech', 's', 7)).rejects.toThrow();
  expect(await cache.draftCount()).toBe(1);
});

it('only discards the exact reading reviewed by the current owner', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta(cacheOwnerKey, 'tech');
  await writeReadingDraft(store, 'tech', 's', { cardSeq: 4, text: '3.5', unit: 'uF' });
  const old = (await readReadingDraft(cache, 'tech', 's', 4))!;
  await writeReadingDraft(store, 'tech', 's', { cardSeq: 4, text: '8.2', unit: 'uF' });
  expect(await discardReadingDraft(store, 'tech', 's', old)).toBe(false);
  const latest = (await readReadingDraft(cache, 'tech', 's', 4))!;
  expect(latest.text).toBe('8.2');
  await wipeTenantData(store, null);
  await new Cache(store, 'other').putMeta(cacheOwnerKey, 'other');
  expect(await discardReadingDraft(store, 'tech', 's', latest)).toBe(false);
  await wipeTenantData(store, null);
  await cache.putMeta(cacheOwnerKey, 'tech');
  expect(await cache.draftCount()).toBe(1);
  expect(await discardReadingDraft(store, 'tech', 's', latest)).toBe(true);
  expect(await cache.draftCount()).toBe(0);
});

it('keeps a pre-update reading until its own card is edited or deliberately discarded', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta(cacheOwnerKey, 'tech');
  const legacy = { cardSeq: 4, text: '3.5', unit: 'uF' as const, savedAt: '2026-12-10T11:00:00Z' };
  const later = { cardSeq: 7, text: '15', unit: 'Pa' as const };
  const key = readingDraftKey('tech', 'visit');
  await cache.putMeta(key, legacy);
  const read = (seq: number) => readReadingDraft(cache, 'tech', 'visit', seq);
  expect(await read(4)).toEqual(legacy);
  expect(await read(7)).toBeNull();
  await writeReadingDraft(store, 'tech', 'visit', later);
  expect(await read(4)).toEqual(legacy);
  expect(await read(7)).toMatchObject(later);

  await writeReadingDraft(store, 'tech', 'visit', { ...legacy, text: '3.6' });
  expect(await cache.getMeta(key)).toBeNull();
  expect(await cache.draftCount()).toBe(2);
  expect(await discardReadingDraft(store, 'tech', 'visit', legacy)).toBe(false);
  const edited = (await read(4))!;
  expect(edited.text).toBe('3.6');
  expect(await discardReadingDraft(store, 'tech', 'visit', edited)).toBe(true);
  expect(await read(4)).toBeNull();
  expect(await read(7)).toMatchObject(later);
  expect(await cache.draftCount()).toBe(1);
});
