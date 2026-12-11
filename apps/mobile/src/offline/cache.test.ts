import type { FaultCode, Page } from '@/api/schemas';

import { Cache } from './cache';
import { LocalStore, migrate } from './database';
import { nodeDatabase } from './nodeDatabase.testutil';

const model = '0190a6e4-0000-7000-8000-00000000d001';

function page(n: number, text = `Page ${n} text`): Page {
  return {
    id: `0190a6e4-0000-7000-8000-0000000p${String(n).padStart(4, '0')}`.replace('p', '0'),
    document_id: '0190a6e4-0000-7000-8000-00000000c001',
    document_title: '48TC Service',
    number: n,
    kind: 'procedure',
    text,
    image_url: `https://storage.test/${n}.png`,
    warnings: n === 1 ? ['Disconnect power'] : [],
  };
}

const code: FaultCode = {
  id: '0190a6e4-0000-7000-8000-00000000f001',
  document_id: '0190a6e4-0000-7000-8000-00000000c001',
  document_title: '48TC Service',
  page_id: page(1).id,
  page_number: 1,
  code: 'E4',
  meaning: 'Low pressure lockout (50% duty)',
  probable_causes: ['Low charge'],
};

async function setup() {
  const db = nodeDatabase();
  await migrate(db);
  return Object.assign(new Cache(new LocalStore(db)), { db });
}

describe('Cache library', () => {
  it('finds fault codes and page text offline, escaping LIKE wildcards', async () => {
    const cache = await setup();
    await cache.putLibrary(model, [page(1, 'Check the low pressure switch'), page(2, 'Fan motor wiring 50% speed')], [code]);
    const found = await cache.searchOffline('e4');
    expect(found.faultCodes.map((c) => c.code)).toEqual(['E4']);
    const pages = await cache.searchOffline('pressure switch');
    expect(pages.pages.map((p) => p.number)).toEqual([1]);
    expect((await cache.searchOffline('50%')).pages.map((p) => p.number)).toEqual([2]);
    expect((await cache.searchOffline('5_%')).pages).toEqual([]);
  });

  it('serves a saved page with its warnings and saved image', async () => {
    const cache = await setup();
    await cache.putLibrary(model, [page(1)], []);
    expect(await cache.page(page(1).id)).toMatchObject({ number: 1, warnings: ['Disconnect power'], image_url: null });
    await cache.setPageImage(page(1).id, 'file:///cache/pages/1.png', 1000);
    expect((await cache.page(page(1).id))?.image_url).toBe('file:///cache/pages/1.png');
  });

  it('lists pages that still need their image', async () => {
    const cache = await setup();
    await cache.putLibrary(model, [page(1), page(2)], []);
    await cache.setPageImage(page(1).id, 'file:///cache/pages/1.png', 1000);
    expect(await cache.pagesWithoutImages([page(1).id, page(2).id, 'missing'])).toEqual([page(2).id]);
  });

  it('evicts least recently used images until under budget, sparing pages in use', async () => {
    const cache = await setup();
    await cache.putLibrary(model, [page(1), page(2), page(3)], []);
    for (const n of [1, 2, 3]) {
      await cache.setPageImage(page(n).id, `file:///cache/pages/${n}.png`, 100);
      await cache.db.runAsync('UPDATE cached_pages SET last_accessed_at = ? WHERE id = ?', [`2026-12-0${4 - n}T00:00:00Z`, page(n).id]);
    }
    // Oldest first: page 3, then 2, then 1.
    expect(await cache.evictPageImages(250, new Set())).toEqual(['file:///cache/pages/3.png']);
    expect(await cache.pageImageBytes()).toBe(200);
    expect(await cache.evictPageImages(50, new Set([page(2).id]))).toEqual(['file:///cache/pages/1.png']);
    expect((await cache.page(page(1).id))?.image_url).toBeNull();
    expect(await cache.pageImageBytes()).toBe(100);
  });
});
