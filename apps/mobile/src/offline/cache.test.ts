import { ApiError, ContractError } from '@/api/errors';
import type { FaultCode, Page } from '@/api/schemas';

import { Cache, cachedRead, pageImageBudgetBytes } from './cache';
import { LocalStore, migrate, wipeTenantData } from './database';
import { savedLocations } from './locations';
import { migrations } from './migrations';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox } from './outbox';

const model = '0190a6e4-0000-7000-8000-00000000d001';

it.each([408, 429, 503])('checks the saved directory when a lookup returns %d', async status => {
  const saved = { items: [{ serial: 'AR-1' }], _offline: { savedAt: '2026-12-12T01:00:00Z' } };
  const read = jest.fn(async () => saved);
  const save = jest.fn();
  const fetch = async () => { throw new ApiError(status, null); };
  await expect(cachedRead(fetch, read, save, 'directory')).resolves.toEqual(saved);
  expect(save).not.toHaveBeenCalled();
  await expect(cachedRead(fetch, async () => null, save, 'directory')).rejects.toMatchObject({ status });
});

it('does not substitute saved units after an access, version or contract error', async () => {
  const saved = { items: [{ serial: 'AR-1' }] };
  const read = jest.fn(async () => saved);
  const errors = [401, 403, 404, 426].map(code => new ApiError(code, null));
  for (const error of [...errors, new ContractError('unit', 'missing')]) {
    await expect(cachedRead<typeof saved>(async () => { throw error; }, read, jest.fn(), 'directory')).rejects.toBe(error);
  }
  expect(read).not.toHaveBeenCalled();
});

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
  const cache = Object.assign(new Cache(new LocalStore(db), 'tech'), { db });
  await cache.putMeta('owner_user_id', 'tech');
  return cache;
}

const sensor = {
  id: 'inlet', part_number: '003-420', description: 'Inlet sensor',
  document_id: page(1).document_id, document_title: page(1).document_title, page_id: page(1).id, page_number: 1,
};

describe('Saved manual parts', () => {
  it('keeps an exact part first through paging and applies page, manual, model and user filters', async () => {
    const cache = await setup();
    const partial = Array.from({ length: 124 }, (_, n) => ({
      ...sensor, id: 'suffix-' + n, part_number: '0-' + n + '-003-420',
    }));
    await cache.putLibrary('tech', model, [page(1)], [], [...partial, sensor]);
    const first = await cache.searchOffline('003-420', model);
    expect(first.parts[0]).toEqual(sensor);
    expect(first.pages).toEqual([]); // No part numbers in the extracted page text.
    expect(first.next).toBe(20);
    const last = await cache.searchOffline('SENSOR', model, 'procedure', { documentId: sensor.document_id, offset: 120 });
    expect(last.parts).toHaveLength(5);
    expect(last.next).toBeUndefined();
    expect((await cache.searchOffline('003-420', 'other')).parts).toEqual([]);
    expect((await cache.searchOffline('003-420', model, 'wiring')).parts).toEqual([]);
    expect((await cache.searchOffline('003-420', model, null, { documentId: 'other' })).parts).toEqual([]);
    expect((await cache.searchOffline('%')).parts).toEqual([]);
    await cache.putMeta('owner_user_id', 'second');
    expect((await cache.searchOffline('003-420')).parts).toEqual([]);
  });

  it('respects a shared page, replacements and page withdrawal', async () => {
    const cache = await setup();
    await cache.putLibrary('tech', model, [page(1)], [], [sensor]);
    await cache.putLibrary('tech', 'second', [page(1)], [], [sensor]);
    await cache.putLibrary('tech', model, [], []);
    expect((await cache.searchOffline('sensor', model)).parts).toEqual([]);
    expect((await cache.searchOffline('sensor', 'second')).parts).toEqual([sensor]);
    await cache.putLibrary('tech', 'second', [page(1)], [], []);
    expect((await cache.searchOffline('sensor')).parts).toEqual([]);
    await cache.putLibrary('tech', 'second', [page(1)], [], [sensor]);
    await cache.forgetPage(sensor.page_id);
    expect((await cache.searchOffline('sensor')).parts).toEqual([]);
    expect(await cache.db.getAllAsync('SELECT id FROM cached_parts', [])).toEqual([]);
  });

  it('keeps the last complete index after an interrupted refresh', async () => {
    const cache = await setup();
    await cache.putLibrary('tech', model, [page(1)], [], [sensor]);
    await cache.db.execAsync(`CREATE TRIGGER full_disk BEFORE INSERT ON cached_parts
      BEGIN SELECT RAISE(ABORT, 'test disk full'); END`);
    await expect(cache.putLibrary('tech', model, [page(1, 'Replacement')], [], [sensor])).rejects.toThrow('disk full');
    expect((await cache.searchOffline('sensor', model)).parts).toEqual([sensor]);
    expect((await cache.page(page(1).id))?.text).toBe(page(1).text);
  });

  it('refreshes a legacy download once without throwing away its scans or draft', async () => {
    const db = nodeDatabase();
    await db.execAsync(migrations.slice(0, 4).join('') + 'PRAGMA user_version = 4;');
    const cache = new Cache(new LocalStore(db), 'tech');
    await cache.putMeta('owner_user_id', 'tech');
    await cache.putMeta('draft:test', { text: 'Carry over' });
    await db.runAsync('INSERT INTO sync_meta (key, value) VALUES (?, ?)', [
      'manual:tech:' + model, JSON.stringify({ count: 1, refreshed: Date.now() }),
    ]);
    await db.runAsync('INSERT INTO cached_pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      page(1).id, sensor.document_id, model, 'Manual', 1, 'parts', 'Saved text', '[]', 'file:///page.png', 16, '2026-12-13',
    ]);
    await db.runAsync('INSERT INTO cached_model_pages VALUES (?, ?)', [model, page(1).id]);
    const scans = () => new Set(['file:///page.png']);
    expect(await cache.recentLibrary(model, scans)).toBe(true);
    await migrate(db);
    expect(await cache.recentLibrary(model, scans)).toBe(false);
    expect(await cache.page(page(1).id)).toMatchObject({ text: 'Saved text', image_url: 'file:///page.png' });
    expect(await cache.getMeta('draft:test')).toEqual({ text: 'Carry over' });
    await cache.putLibrary('tech', model, [page(1)], [], [sensor]);
    expect(await cache.recentLibrary(model, scans)).toBe(true);
    expect((await cache.searchOffline('003-420', model)).parts).toEqual([sensor]);
  });

  it('removes the index on account change and ignores a late download', async () => {
    const cache = await setup();
    await cache.putLibrary('tech', model, [page(1)], [], [sensor]);
    await wipeTenantData(new LocalStore(cache.db), null);
    await cache.putMeta('owner_user_id', 'another');
    await cache.putLibrary('tech', model, [page(1)], [], [sensor]);
    expect(await cache.db.getAllAsync('SELECT id FROM cached_parts', [])).toEqual([]);
  });
});

describe('Cache library', () => {
  it('starts a short preview with the requested identifier and keeps a complete number on a suffix match', async () => {
    const cache = await setup();
    const parts = 'CAP-4505 capacitor. MTR-1081 fan. LPS-0042 pressure switch. 003-420 inlet sensor.';
    await cache.putLibrary('tech', model, [page(1, parts)], []);
    const lookup = async (term: string) => (await cache.searchOffline(term)).pages[0]?.snippet;
    expect(await lookup('003-420')).toBe('003-420 inlet sensor.');
    expect(await lookup('420')).toBe('003-420 inlet sensor.');
    expect(await lookup('MTR-1081')).toContain('MTR-1081 fan');
  });

  it('shows the exact saved code before the 20-result cutoff, even with a lower-case query', async () => {
    const cache = await setup();
    const others = Array.from({ length: 27 }, (_, n) => ({ ...code, id: 'other-' + n, code: 'A' + n + 'E4' }));
    await cache.putLibrary('tech', model, [page(1)], [...others, code]);
    const matches = await cache.searchOffline('e4', model);
    expect(matches.faultCodes).toHaveLength(20);
    expect(matches.faultCodes[0]).toEqual(code);
  });

  it('filters before limiting saved pages and faults, retaining both model and page type', async () => {
    const cache = await setup();
    const procedures = Array.from({ length: 24 }, (_, n) => page(n + 1, 'Fan checks'));
    const wiring = { ...page(25, 'Indoor fan circuit'), kind: 'wiring' as const };
    const fault = { ...code, meaning: 'Fan failed' };
    const diagramCode = { ...fault, id: 'diagram', page_id: wiring.id, page_number: wiring.number };
    await cache.putLibrary('tech', model, [...procedures, wiring], [fault, diagramCode]);
    await cache.putLibrary('tech', 'another-model', [{ ...wiring, id: 'other-diagram' }], []);
    const matches = await cache.searchOffline('fan', model, 'wiring');
    expect(matches.pages.map(p => p.id)).toEqual([wiring.id]);
    expect(matches.faultCodes).toEqual([diagramCode]);
    expect(await cache.searchOffline('fan', model, 'parts')).toEqual({ pages: [], parts: [], faultCodes: [] });
  });

  it('continues into later saved manuals and codes without repeating the first twenty', async () => {
    const cache = await setup();
    const pages = Array.from({ length: 22 }, (_, n) => page(n + 1, 'Fan terminals'));
    const last = { ...page(23, 'Fan diagram'), document_id: 'z', document_title: 'Wiring supplement' };
    const codes = [...pages, last].map(p => ({
      ...code, id: 'f' + p.number, code: 'F' + (100 + p.number), meaning: 'Fan',
      page_id: p.id, page_number: p.number, document_id: p.document_id, document_title: p.document_title,
    }));
    await cache.putLibrary('tech', model, [...pages, last], codes);
    const first = await cache.searchOffline('fan', model);
    expect(first.next).toBe(20);
    const more = await cache.searchOffline('fan', model, null, { offset: first.next });
    expect(more.next).toBeUndefined();
    expect([...first.pages, ...more.pages].map(p => p.number)).toEqual([...pages, last].map(p => p.number));
    expect([...first.faultCodes, ...more.faultCodes]).toEqual(codes);
    const specific = await cache.searchOffline('fan', model, 'procedure', { documentId: 'z' });
    expect(specific.pages.map(p => p.id)).toEqual([last.id]);
    expect(specific.faultCodes).toEqual([codes.at(-1)]);
    expect((await cache.searchOffline('fan', 'wrong', null, { documentId: 'z' })).pages).toEqual([]);
    await cache.putMeta('owner_user_id', 'another tech');
    expect(await cache.searchOffline('fan', model, null, { offset: first.next })).toEqual({ pages: [], parts: [], faultCodes: [] });
  });

  it('offers further results if only the code list continues, but stops at an exact boundary', async () => {
    const cache = await setup();
    const codes = Array.from({ length: 40 }, (_, n) => ({ ...code, id: 'f' + n, code: 'F' + (100 + n) }));
    await cache.putLibrary('tech', model, [page(1)], codes);
    const first = await cache.searchOffline('pressure');
    expect(first.next).toBe(20);
    const more = await cache.searchOffline('pressure', null, null, { offset: first.next });
    expect(more.faultCodes).toEqual(codes.slice(20));
    expect(more.next).toBeUndefined();
  });

  it('saves a long manual without holding the phone queue for one native write per row', async () => {
    const cache = await setup();
    const pages = Array.from({ length: 480 }, (_, i) => page(i + 1, `Fan ${i + 1}: 5 µF at 25°C`));
    const last = { ...pages[479]!, warnings: ['Check "A" first', 'Line 1\nLine 2'] };
    pages[479] = last;
    const codes = pages.map(p => ({
      ...code, id: `fault-${p.number}`, code: `ERR-${p.number}`, page_id: p.id, page_number: p.number,
    }));
    const writes = jest.spyOn(cache.db, 'runAsync');
    await cache.putLibrary('tech', model, pages, codes);
    const count = writes.mock.calls.length;
    expect(await cache.recentLibrary(model, () => null)).toBe(true);
    expect(await cache.listSavedPages(model)).toHaveLength(480);
    expect(await cache.page(last.id)).toMatchObject({ warnings: last.warnings, text: last.text });
    expect((await cache.searchOffline('ERR-480', model)).faultCodes).toEqual([codes[479]]);
    expect(count).toBeLessThan(24);
  });

  it('skips only a recent, complete manual for this technician, including after reopening', async () => {
    const cache = await setup();
    expect(await cache.recentLibrary(model, () => null)).toBe(false);
    const before = Date.now();
    await cache.putLibrary('tech', model, [page(1), page(2)], [code]);
    const reopened = new Cache(new LocalStore(cache.db), 'tech');
    // The browser saves only the text. Phones also require both scans.
    expect(await reopened.recentLibrary(model, () => null)).toBe(true);
    const list = jest.fn(() => new Set<string>());
    expect(await reopened.recentLibrary('another', list)).toBe(false);
    expect(list).not.toHaveBeenCalled();
    expect(await reopened.recentLibrary(model, () => new Set())).toBe(false);
    await cache.setPageImage(page(1).id, 'file:///first', 10);
    await cache.setPageImage(page(2).id, 'file:///second', 10);
    const images = new Set(['file:///first', 'file:///second']);
    expect(await reopened.recentLibrary(model, () => images)).toBe(true);
    expect(await reopened.recentLibrary(model, () => images, Date.now() + 300_000)).toBe(false);
    expect(await reopened.recentLibrary(model, () => images, before - 1)).toBe(false);
    expect(await reopened.recentLibrary(model, () => new Set(['file:///second']))).toBe(false);
    await cache.db.runAsync('DELETE FROM cached_pages WHERE id = ?', [page(2).id]);
    expect(await reopened.recentLibrary(model, () => null)).toBe(false);
    await cache.putLibrary('tech', model, [page(1)], []);
    await cache.putMeta('owner_user_id', 'next-tech');
    expect(await reopened.recentLibrary(model, () => null)).toBe(false);
    expect(await new Cache(new LocalStore(cache.db), 'next-tech').recentLibrary(model, () => null)).toBe(false);
  });

  it('fences delayed job lists, details, files and writes when another technician signs in', async () => {
    const { db } = await setup();
    const store = new LocalStore(db);
    const previous = new Cache(store, 'tech');
    const outbox = new Outbox(store, 'tech');
    await previous.putDoc('jobs:me', { items: ['mine'] });
    expect(await previous.getDoc('jobs:me')).toMatchObject({ items: ['mine'] });
    await previous.putLibrary('tech', model, [page(1)], []);
    await previous.setPageImage(page(1).id, 'file:///old-page', 25);
    const removed = await wipeTenantData(store, null);
    const current = new Cache(store, 'next-tech');
    await current.putMeta('owner_user_id', 'next-tech');
    await current.putDoc('jobs:me', { items: ['new'] });
    await current.put('cached_jobs', 'new', { id: 'new' });
    await current.putLibrary('next-tech', model, [page(1)], [code]);
    expect(await previous.getDoc('jobs:me')).toBeNull();
    expect(await previous.get('cached_jobs', 'new')).toBeNull();
    expect(await previous.page(page(1).id)).toBeNull();
    expect(await previous.searchOffline('E4')).toEqual({ faultCodes: [], parts: [], pages: [] });
    expect(await previous.listSavedPages()).toEqual([]);
    expect(await previous.pageCount()).toBe(0);
    expect(await current.pageCount()).toBe(1);
    await previous.putDoc('jobs:me', { items: ['old'] });
    await previous.put('cached_jobs', 'old', { id: 'old' });
    await previous.put('cached_sessions', 'old', { id: 'old' });
    expect(await current.getDoc('jobs:me')).toMatchObject({ items: ['new'] });
    expect(await current.get('cached_jobs', 'old')).toBeNull();
    expect(await current.get('cached_sessions', 'old')).toBeNull();
    expect(removed.pages).toEqual(['file:///old-page']);
    await expect(outbox.enqueue({ id: 'late', method: 'POST', resourceId: 'late', path: '/v1/jobs', body: {} })).rejects.toThrow();
    expect(await outbox.all()).toEqual([]);
  });

  it('finds fault codes and page text offline, escaping LIKE wildcards', async () => {
    const cache = await setup();
    await cache.putLibrary('tech', model, [page(1, 'Check the low pressure switch'), page(2, 'Fan motor wiring 50% speed')], [code]);
    const found = await cache.searchOffline('e4');
    expect(found.faultCodes.map((c) => c.code)).toEqual(['E4']);
    const pages = await cache.searchOffline('pressure switch');
    expect(pages.pages.map((p) => p.number)).toEqual([1]);
    expect((await cache.searchOffline('50%')).pages.map((p) => p.number)).toEqual([2]);
    expect((await cache.searchOffline('5_%')).pages).toEqual([]);
  });

  it('filters offline results by model and keeps pages shared by two models', async () => {
    const cache = await setup();
    const secondModel = '0190a6e4-0000-7000-8000-00000000d002';
    const shared = page(1, 'Pressure switch');
    const other = { ...page(2, 'Pressure sensor'), document_id: 'second-manual' };
    await cache.putLibrary('tech', model, [shared], [code]);
    await cache.putLibrary('tech', secondModel, [shared, other], [code, { ...code, id: 'other-code', document_id: other.document_id, page_id: other.id }]);

    expect((await cache.savedFaultCodes(model)).map((c) => c.id)).toEqual([code.id]);
    expect((await cache.savedFaultCodes(secondModel)).map((c) => c.id)).toEqual([code.id, 'other-code']);
    expect(await cache.savedFaultCodes('unknown-model')).toEqual([]);
    const first = await cache.searchOffline('pressure', model);
    expect(first.pages.map((p) => p.id)).toEqual([shared.id]);
    expect(first.faultCodes.map((c) => c.id)).toEqual([code.id]);
    const second = await cache.searchOffline('pressure', secondModel);
    expect(second.pages).toHaveLength(2);
    expect(second.faultCodes).toHaveLength(2);
    expect((await cache.searchOffline('pressure')).pages).toHaveLength(2);
    await cache.putLibrary('tech', secondModel, [other], []);
    expect((await cache.searchOffline('pressure', secondModel)).pages.map(p => p.id)).toEqual([other.id]);
    expect((await cache.searchOffline('pressure', model)).pages.map(p => p.id)).toEqual([shared.id]);
  });

  it('retires superseded pages and codes while keeping manuals used by another model', async () => {
    const cache = await setup();
    const remaining = { ...page(2, 'motor'), document_id: 'other' };
    const retired = { ...page(3, 'retired'), document_id: 'obsolete' };
    await cache.putLibrary('tech', model, [page(1), remaining, retired], [code]);
    await cache.putLibrary('tech', 'second', [page(1)], [code]);
    await cache.setPageImage(retired.id, 'file:///old', 120);
    await cache.setPageImage(page(1).id, 'file:///shared', 100);
    const evicted = await cache.putLibrary('tech', model, [remaining], []);
    expect(await cache.page(retired.id)).toBeNull();
    expect(evicted).toEqual(['file:///old']);
    expect(await cache.searchOffline('retired')).toEqual({ pages: [], parts: [], faultCodes: [] });
    expect((await cache.page(page(1).id))?.image_url).toBe('file:///shared');
    expect((await cache.searchOffline('E4')).faultCodes).toHaveLength(1);
    // Same page, but the corrected publication no longer contains E4.
    await cache.putLibrary('tech', 'second', [page(1)], []);
    expect((await cache.searchOffline('E4')).faultCodes).toHaveLength(0);
    expect(await cache.pageCount()).toBe(2);
  });

  it('lists real saved pages, grouped by manual and filtered by model', async () => {
    const cache = await setup();
    const secondModel = 'second-model';
    const shared = page(2);
    const other = { ...page(3), document_id: 'another-manual', document_title: 'Another manual' };
    await cache.putLibrary('tech', model, [shared, page(1)], []);
    await cache.putLibrary('tech', secondModel, [shared, other], []);

    expect((await cache.listSavedPages()).map((p) => p.id)).toEqual([page(1).id, shared.id, other.id]);
    expect((await cache.listSavedPages(model)).map((p) => p.id)).toEqual([page(1).id, shared.id]);
    expect((await cache.listSavedPages(secondModel)).map((p) => p.id)).toEqual([shared.id, other.id]);
    expect(await cache.listSavedPages('unknown-model')).toEqual([]);
  });

  it('upgrades saved code citations and removes their model links on sign-out', async () => {
    const db = nodeDatabase();
    await db.execAsync(migrations[0]!);
    await db.execAsync('PRAGMA user_version = 1');
    await db.runAsync(
      'INSERT INTO cached_fault_codes VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [code.id, model, code.code, code.meaning, '[]', code.page_id, code.document_title, code.page_number],
    );
    for (const n of [1, 2]) {
      await db.runAsync(
        'INSERT INTO cached_pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)',
        [page(n).id, code.document_id, 'first-model', code.document_title, n, 'spec', 'compressor', '[]', '2026-01-01'],
      );
    }
    await migrate(db);
    const store = new LocalStore(db);
    const cache = new Cache(store, 'tech');
    expect(await cache.pageCount()).toBe(0);
    await cache.putMeta('owner_user_id', 'tech');
    expect((await cache.searchOffline(code.code, model)).faultCodes).toHaveLength(1);
    expect((await cache.searchOffline('compressor', model)).pages).toHaveLength(2);
    await wipeTenantData(store, null);
    expect(await store.all('SELECT * FROM cached_model_pages')).toEqual([]);
  });

  it('discards a library response that arrives after the account changes', async () => {
    const cache = await setup();
    await cache.putMeta('owner_user_id', 'next-tech');
    expect(await cache.putLibrary('tech', model, [page(1)], [code])).toBeNull();
    expect(await cache.pageCount()).toBe(0);
    expect((await cache.searchOffline(code.code)).faultCodes).toEqual([]);
  });

  it('serves a saved page with its warnings and saved image', async () => {
    const cache = await setup();
    await cache.putLibrary('tech', model, [page(1)], []);
    expect(await cache.page(page(1).id)).toMatchObject({ number: 1, warnings: ['Disconnect power'], image_url: null });
    await cache.setPageImage(page(1).id, 'file:///cache/pages/1.png', 1000);
    expect((await cache.page(page(1).id))?.image_url).toBe('file:///cache/pages/1.png');
  });

  it('lists pages that still need their image', async () => {
    const cache = await setup();
    await cache.putLibrary('tech', model, [page(1), page(2)], []);
    await cache.setPageImage(page(1).id, 'file:///cache/pages/1.png', 1000);
    expect(await cache.pagesWithoutImages([page(1).id, page(2).id, 'missing'], () => true)).toEqual([page(2).id]);
  });

  it('downloads a scan again after system cleanup removed it from the cache', async () => {
    const cache = await setup();
    await cache.putLibrary('tech', model, [page(1), page(2)], []);
    await cache.setPageImage(page(1).id, 'file:///removed', 100);
    await cache.setPageImage(page(2).id, 'file:///still-here', 200);
    const needed = await cache.pagesWithoutImages([page(1).id, page(2).id], uri => uri === 'file:///still-here');
    expect(needed).toEqual([page(1).id]);
    expect(await cache.pageImageBytes()).toBe(200);
    expect(await cache.page(page(1).id)).toMatchObject({ image_url: null, text: 'Page 1 text', warnings: ['Disconnect power'] });
  });

  it('keeps a single complete copy when two concurrent manuals share a page', async () => {
    const cache = await setup();
    await cache.putLibrary('tech', model, [page(1)], []);
    const [first, duplicate] = await Promise.all([
      cache.setPageImage(page(1).id, 'file:///first.png', 44),
      cache.setPageImage(page(1).id, 'file:///second.png', 66),
    ]);
    expect(first).toEqual({ state: 'saved', remove: [] });
    expect(duplicate).toEqual({ state: 'present', remove: ['file:///second.png'] });
    expect((await cache.page(page(1).id))?.image_url).toBe('file:///first.png');
    expect(await cache.pageImageBytes()).toBe(44);
    await cache.putMeta('owner_user_id', 'somebody-else');
    expect(await cache.setPageImage(page(1).id, 'file:///late.png', 22))
      .toEqual({ state: 'retired', remove: ['file:///late.png'] });
  });

  it('never exceeds the scan limit or removes an assigned page to make room for another', async () => {
    const cache = await setup();
    await cache.putLibrary('tech', model, [page(1), page(2), page(3)], []);
    await cache.put('cached_jobs', 'work', { id: 'work', assigned_to: 'tech', status: 'open', asset_id: 'unit',
      asset: { id: 'unit', equipment_model_id: model, version: 1 } });
    await cache.setPageImage(page(1).id, 'file:///active', pageImageBudgetBytes - 10);
    const [second, full] = await Promise.all([
      cache.setPageImage(page(2).id, 'file:///fits', 10),
      cache.setPageImage(page(3).id, 'file:///extra', 11),
    ]);
    expect(await cache.pageImageBytes()).toBe(pageImageBudgetBytes);
    expect(second).toEqual({ state: 'saved', remove: [] });
    expect(full).toEqual({ state: 'full', remove: ['file:///extra'] });
    expect(await cache.page(page(3).id)).toMatchObject({ image_url: null, text: 'Page 3 text' });
    await cache.put('cached_jobs', 'work', { id: 'work', status: 'closed' });
    expect(await cache.setPageImage(page(3).id, 'file:///later', 11, new Set([page(2).id])))
      .toEqual({ state: 'saved', remove: ['file:///active'] });
    expect(await cache.pageImageBytes()).toBe(21);
  });

  it('keeps scans for every open assignment, even when another bundle includes the same page', async () => {
    const cache = await setup();
    const visit = async (unit: string, status: string, assigned_to = 'tech') =>
      cache.put('cached_jobs', unit, { id: unit, status, assigned_to, asset_id: unit,
        asset: { id: unit, equipment_model_id: unit, version: 1 } });
    await visit('active', 'in_progress');
    await visit('waiting', 'open');
    await visit('past', 'closed');
    await visit('team', 'open', 'coworker');
    await cache.putLibrary('tech', 'active', [page(1), page(2)], []);
    await cache.putLibrary('tech', 'waiting', [page(3)], []);
    await cache.putLibrary('tech', 'past', [page(2), page(4)], []);
    await cache.putLibrary('tech', 'team', [page(5)], []);
    await cache.putLibrary('tech', 'latest', [page(6)], []);
    for (let n = 1; n <= 6; n++) {
      await cache.setPageImage(page(n).id, `file:///${n}`, 100);
    }
    const keep = new Set([page(6).id]);
    expect((await cache.evictPageImages(100, keep)).sort()).toEqual(['file:///4', 'file:///5']);
    expect(await cache.pageImageBytes()).toBe(400);
    await visit('active', 'closed');
    await visit('waiting', 'open', 'coworker');
    expect((await cache.evictPageImages(100, keep)).sort()).toEqual(['file:///1', 'file:///2', 'file:///3']);
    expect(await cache.pageImageBytes()).toBe(100);
    expect((await cache.page(page(2).id))?.text).toBe('Page 2 text');
  });

  it('spares the corrected model of an assigned unit, without retaining obsolete scans', async () => {
    const cache = await setup();
    await cache.put('cached_jobs', 'mine', { id: 'mine', assigned_to: 'tech', status: 'open', asset_id: 'outdoor',
      asset: { id: 'outdoor', version: 1, equipment_model_id: 'old' } });
    await cache.put('cached_assets', 'outdoor', { id: 'outdoor', version: 2, equipment_model_id: 'corrected' });
    await cache.putLibrary('tech', 'old', [page(1)], []);
    await cache.putLibrary('tech', 'corrected', [page(2)], []);
    await cache.setPageImage(page(1).id, 'file:///old', 100);
    await cache.setPageImage(page(2).id, 'file:///corrected', 100);
    expect(await cache.evictPageImages(0, new Set())).toEqual(['file:///old']);
  });

  it('evicts least recently used images until under budget, sparing pages in use', async () => {
    const cache = await setup();
    await cache.putLibrary('tech', model, [page(1), page(2), page(3)], []);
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

it('finds saved sites beyond the first directory page without leaking another account’s results', async () => {
  const cache = await setup();
  const sites = Array.from({ length: 50 }, (_, i) => ({ id: String(i), name: 'Office ' + i, version: 1 }));
  const bakery = { id: 'bakery', name: 'Oak Bakery', address: '23 Maple St', version: 1 };
  await cache.rememberDirectory('sites', sites);
  await cache.rememberDirectory('sites', [bakery, { ...sites[0]!, name: 'Renamed' }]);
  expect((await cache.savedSites(' MAPLE '))?.items).toEqual([bakery]);
  expect((await cache.savedSites('office'))?.items).toHaveLength(49);
  await cache.putMeta('owner_user_id', 'another');
  expect(await cache.savedSites('')).toBeNull();
  await cache.rememberDirectory('sites', [{ ...bakery, id: 'wrong' }]);
  await cache.putMeta('owner_user_id', 'tech');
  expect((await cache.savedSites('oak'))?.items).toEqual([bakery]);
});

it('finds saved units by site, make, model and serial even if only a job was opened', async () => {
  const cache = await setup();
  const unit = { id: 'abc', site_id: 'site', site_name: 'North Depot', site_address: '47 Hill Road', model_text: 'AC-42',
    manufacturer_text: 'Aurora', serial: 'W441', version: 1, has_manuals: true };
  await cache.put('cached_jobs', 'work', { asset: unit });
  for (const term of ['depOT', 'auRoRA', 'ac-42', ' AuROra AC-42 ', 'w44', '47 HiLL']) {
    expect((await cache.savedAssets(term))?.items).toEqual([unit]);
  }
  await cache.rememberDirectory('assets', [{ ...unit, version: 2, serial: 'REVISED' }]);
  await cache.put('cached_assets', unit.id, { ...unit, history: [] });
  expect((await cache.savedAssets(''))?.items).toMatchObject([{ id: unit.id, serial: 'REVISED' }]);
  expect((await cache.savedAssets('w44'))?.items).toHaveLength(0);
  await cache.putMeta('owner_user_id', 'other');
  expect(await cache.savedAssets('')).toBeNull();
});

it('uses a corrected site address in saved visits and equipment without changing the unit revision', async () => {
  const cache = await setup();
  const unit = {
    id: 'a', site_id: 'site', site_name: 'Heights', site_version: 1, site_address: '77 Old Lane',
    manufacturer_text: 'Aurora', model_text: 'AR-48', version: 1, has_manuals: false,
  };
  const job = { id: 'j', asset_id: unit.id, asset: unit, version: 1, opened_at: '2026-12-01T13:00:00Z', status: 'open' as const, fix_record_ids: [] };
  await cache.put('cached_assets', unit.id, { ...unit, history: [] });
  await cache.db.runAsync('UPDATE cached_assets SET updated_at = ?', ['2026-11-30T12:30:00Z']);
  await cache.put('cached_jobs', job.id, job);
  expect((await cache.savedSites('old lane'))?.items).toEqual([
    { id: unit.site_id, version: 1, name: unit.site_name, address: unit.site_address },
  ]);
  await cache.rememberDirectory('sites', [{ id: unit.site_id, version: 1, name: unit.site_name, address: unit.site_address }]);
  const corrected = { ...unit, site_version: 2, site_address: '7 New Lane' };
  await cache.putJobPage('jobs:me', { items: [{ ...job, id: 'second', asset: corrected }] }, Date.now(), new AbortController().signal);
  await cache.rememberDirectory('assets', [unit]);
  const saved = await cache.savedUnit(unit.id);
  expect(saved).toMatchObject({ site_address: corrected.site_address, version: 1 });
  expect(saved?.history.map(entry => entry.job_id).sort()).toEqual(['j', 'second']);
  expect(await cache.get('cached_assets', unit.id)).toMatchObject({ history: [], site_address: unit.site_address });
  expect(await cache.get('cached_jobs', job.id)).toMatchObject({ asset: { site_address: corrected.site_address } });
  expect((await cache.savedSites('old lane'))?.items).toEqual([]);
  expect((await cache.savedSites('new lane'))?.items).toHaveLength(1);
  expect((await cache.savedAssets('old lane'))?.items).toEqual([]);
  expect((await cache.savedAssets('new lane'))?.items).toHaveLength(1);
  await cache.rememberDirectory('sites', [{ id: 'site', name: 'Heights', version: 3, address: null }]);
  expect((await cache.savedUnit(unit.id))?.site_address).toBeNull();
  expect((await cache.savedAssets('new lane'))?.items).toEqual([]);
  expect((await cache.savedJobPage('jobs:me'))?.items[0]).toMatchObject({ asset: { site_address: null } });
});

it('offers only stored reports with the correct ID to the signed-in technician', async () => {
  const cache = await setup();
  await cache.putDoc('fix:r1', { id: 'r1', job_id: 'first' });
  await cache.putDoc('fix:r2', { id: 'r3', job_id: 'second' });
  await cache.putDoc('fix:r4', { id: 'r4' });
  expect(await cache.savedReports()).toEqual(new Map([['r1', 'first']]));
  await cache.putMeta('owner_user_id', 'another');
  expect(await cache.savedReports()).toEqual(new Map());
});

it('follows a unit to its new site without losing the last downloaded service history', async () => {
  const cache = await setup();
  const unit = { id: 'u', manufacturer_text: 'Example', model_text: 'AR-48', has_manuals: true,
    version: 1, site_id: 'old', site_name: 'Downtown', site_address: '77 Old Street', site_version: 12 };
  const moved = { ...unit, version: 2, site_id: 'new', site_name: 'Uptown', site_version: 1, site_address: '3 Hill Rd' };
  const history = [{ job_id: 'past', status: 'closed', opened_at: '2026-10-13T14:00:00Z', reported_fault: 'No heat' }];
  await cache.put('cached_assets', unit.id, { ...unit, history });
  await cache.put('cached_jobs', 'j', { id: 'j', asset_id: unit.id, asset: unit });
  await cache.put('cached_jobs', 'second', { id: 'second', asset_id: moved.id, asset: moved });
  expect(await cache.savedUnit(unit.id)).toMatchObject({ ...moved, history });
  expect(await cache.get('cached_jobs', 'j')).toMatchObject({ asset: moved });
  await cache.rememberDirectory('assets', [{ ...moved, site_version: 2, site_address: null }]);
  await cache.rememberDirectory('assets', [moved]);
  expect((await cache.savedAssets('Hill Rd'))?.items).toEqual([]);
  expect((await cache.savedUnit(unit.id))?.site_address).toBeNull();
});

it('limits a single visit lookup to the unit’s locations, including a newer address from another unit there', async () => {
  const cache = await setup();
  const unit = { id: 'u', version: 1, site_id: 'old', site_name: 'Depot', site_address: '1 St', site_version: 1 };
  const moved = { ...unit, version: 2, site_id: 'next', site_name: 'Workshop', site_address: '2 St' };
  await cache.put('cached_jobs', 'first', { asset: unit });
  await cache.put('cached_jobs', 'second', { asset: moved });
  await cache.put('cached_assets', 'other', { ...moved, id: 'other', site_version: 2, site_address: '3 St' });
  await cache.put('cached_assets', 'unrelated', { ...unit, id: 'unrelated', site_id: 'another-site' });
  const { byId } = await savedLocations(cache.db, 'u');
  expect(byId.get('next')?.address).toBe('3 St');
  expect(byId.has('another-site')).toBe(false);
});

it('does not let an out-of-order unit lookup bring back a withdrawn address', async () => {
  const cache = await setup();
  const earlier = { id: 'u', version: 1, manufacturer_text: 'Example', model_text: 'AT', has_manuals: true,
    site_id: 'shop', site_name: 'Supply', site_address: '25 Test St', site_version: 1 };
  await cache.rememberDirectory('assets', [{ ...earlier, site_address: null, site_version: 2 }]);
  await cache.rememberDirectory('assets', [earlier]);
  expect((await cache.savedAssets('Test St'))?.items).toEqual([]);
});

it('indexes only local jobs and matching reports for this unit and technician', async () => {
  const cache = await setup();
  await cache.put('cached_jobs', 'first', { id: 'first', asset_id: 'unit' });
  await cache.put('cached_jobs', 'other', { id: 'other', asset_id: 'different' });
  await cache.put('cached_jobs', 'mismatch', { id: 'wrong', asset_id: 'unit' });
  await cache.putDoc('fix:mine', { id: 'mine', asset_id: 'unit', job_id: 'second' });
  await cache.putDoc('fix:other', { id: 'other', asset_id: 'different', job_id: 'other' });
  await cache.putDoc('fix:wrong', { id: 'different', asset_id: 'unit', job_id: 'first' });
  expect(await cache.savedUnitLinks('unit')).toEqual({
    jobs: new Set(['first']), reports: new Map([['mine', 'second']]),
  });
  await cache.putMeta('owner_user_id', 'someone-else');
  expect(await cache.savedUnitLinks('unit')).toEqual({ jobs: new Set(), reports: new Map() });
});

it('uses the download time for a legacy unit that grants access but has no job version', async () => {
  const cache = await setup();
  const unit = { id: 'u', site_id: 's', manufacturer_text: 'Aurora', model_text: 'AR-42', has_manuals: true, version: 1 };
  const job = { id: 'j', asset_id: unit.id, status: 'cancelled', opened_at: '2026-11-20T09:00:00Z', version: 2 };
  const entry = { job_id: job.id, opened_at: job.opened_at, can_open_job: true, status: 'open' };
  await cache.put('cached_jobs', job.id, job);
  await cache.put('cached_assets', unit.id, { ...unit, history: [entry] });
  await cache.db.runAsync('UPDATE cached_jobs SET updated_at = ?', ['2026-11-20T09:00:00Z']);
  await cache.db.runAsync('UPDATE cached_assets SET updated_at = ?', ['2026-11-20T10:00:00Z']);
  expect((await cache.savedUnit(unit.id))?.history).toEqual([entry]);
  await cache.db.runAsync('UPDATE cached_jobs SET updated_at = ?', ['2026-11-20T11:00:00Z']);
  expect((await cache.savedUnit(unit.id))?.history).toMatchObject([{ status: 'cancelled', job_version: 2 }]);
  const other = new Cache(new LocalStore(cache.db), 'teammate');
  expect(await other.savedUnit(unit.id)).toBeNull();
});

it('never credits a replacement report with the previous conclusion or its session', async () => {
  const cache = await setup();
  const unit = { id: 'u', site_id: 's', manufacturer_text: 'Aurora', model_text: 'AR-42', has_manuals: true, version: 1 };
  const job = {
    id: 'j', asset_id: unit.id, status: 'closed', opened_at: '2026-11-20T09:00:00Z', version: 5,
    fix_record_id: 'second', fix_record_ids: ['second', 'first'],
  };
  await cache.put('cached_jobs', job.id, job);
  await cache.put('cached_assets', unit.id, { ...unit, history: [{
    job_id: job.id, opened_at: job.opened_at, can_open_job: true, status: 'closed', job_version: 3,
    fix_record_id: 'first', root_cause: 'Dust', session_id: 'previous', outcome: 'callback',
  }] });
  const saved = await cache.savedUnit(unit.id);
  expect(saved?.history).toMatchObject([{
    job_version: 5, fix_record_id: 'second', root_cause: null, session_id: null, outcome: null,
  }]);
});

it('opens a unit from saved visits without inventing a complete service history', async () => {
  const cache = await setup();
  const asset = { id: 'u', site_id: 's', manufacturer_text: 'Aurora', model_text: 'AR-42',
    equipment_model_id: 'm', serial: 'ACT-1047', has_manuals: true, version: 1 };
  const job = { id: 'j1', asset_id: asset.id, status: 'closed', reported_fault: 'Weak cooling', asset,
    opened_at: '2026-11-20T09:00:00Z', version: 1, fix_record_id: 'f1' };
  await cache.put('cached_jobs', job.id, job);
  await cache.putDoc('fix:f1', { root_cause: 'Filter', outcome: 'pending' });
  await cache.put('cached_jobs', 'j2', { ...job, id: 'j2', opened_at: '2026-11-21T10:00:00Z', status: 'open',
    asset: { ...asset, version: 2, model_text: 'AR-48' }, fix_record_id: null });
  await cache.put('cached_jobs', 'j3', { ...job, id: 'j3', asset_id: 'different' });
  expect(await cache.savedUnit('u')).toMatchObject({
    model_text: 'AR-48', _offline: { partial: true },
    history: [{ job_id: 'j2', status: 'open', can_open_job: true },
      { job_id: 'j1', root_cause: 'Filter', outcome: 'pending', can_open_job: true, fix_record_id: 'f1' }],
  });
  expect(await cache.savedUnit('different')).toBeNull();
  await cache.put('cached_assets', 'u', { ...asset, version: 3, history: [] });
  expect(await cache.savedUnit('u')).toMatchObject({ version: 3, history: [] });
  await cache.putMeta('owner_user_id', 'someone-else');
  expect(await cache.savedUnit('u')).toBeNull();
});
