import { Cache } from '@/offline/cache';
import { cacheOwnerKey, prepare, wipeTenantData } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';
import { Outbox } from '@/offline/outbox';

import { emptyFix, rowKey } from './fixForm';
import { readRepairDraft, readRepairIndex, writeRepairDraft, type RepairContext } from './repairDraftStore';

const visit: RepairContext = { kind: 'session', id: 's', assetId: 'unit', proposal: 12, evidence: 'step-3-reading' };
const repair = {
  form: { ...emptyFix('R410A'), root_cause: 'Filter', action: 'Replaced it', notes: 'Checked airflow', pendingCode: 'E4',
    parts: [{ key: 'row-1', part_number: 'FL-123', description: '', quantity: '2' }],
    refrigerant: [{ key: 'row-2', refrigerant: 'R410A', recovered: '0', charged: '0.25' }] },
  after: 6.2,
};

async function setup() {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'me');
  await cache.putMeta(cacheOwnerKey, 'me');
  await writeRepairDraft(store, 'me', visit, repair);
  return { store, cache, outbox: new Outbox(store, 'me') };
}

it('lists manual and guided reports without including any repair text or another technician’s drafts', async () => {
  const { store, cache, outbox } = await setup();
  await writeRepairDraft(store, 'me', { ...visit, kind: 'job', id: 'job', proposal: null }, repair);
  await writeRepairDraft(store, 'me', { ...visit, id: 'other', proposal: null }, repair);
  expect(await readRepairIndex(store, 'me')).toEqual({ job: { job: 'manual' }, session: { s: 'guided', other: 'manual' } });
  await outbox.enqueue({ id: 'close', resourceId: 's', method: 'POST', path: '/v1/sessions/s/close', body: {} });
  expect((await readRepairIndex(store, 'me')).session).toEqual({ other: 'manual' });
  await cache.putMeta(cacheOwnerKey, 'other');
  for (const id of ['me', 'other']) {
    expect(await readRepairIndex(store, id)).toEqual({ job: {}, session: {} });
  }
});

it('restores notes, parts, refrigerant, pending codes and the exact follow-up after restart', async () => {
  const { store, cache } = await setup();
  const restored = await readRepairDraft(await prepare(store.db), 'me', visit);
  expect(restored).toMatchObject({ status: 'ready', after: 6.2, form: {
    root_cause: 'Filter', action: 'Replaced it', notes: 'Checked airflow', pendingCode: 'E4',
    parts: [{ part_number: 'FL-123', quantity: '2' }], refrigerant: [{ charged: '0.25' }],
  } });
  if (restored?.status !== 'ready') throw new Error('missing draft');
  expect(restored.form.parts[0]?.key).not.toBe(rowKey());
  expect(await cache.draftCount()).toBe(1);
});

it('never carries a recheck over a corrected reading or submits an old proposal or unit', async () => {
  const { store } = await setup();
  expect(await readRepairDraft(store, 'me', { ...visit, evidence: 'replacement' })).toMatchObject({ status: 'ready', after: null, changedReading: true });
  expect(await readRepairDraft(store, 'me', { ...visit, proposal: 18 })).toMatchObject({ status: 'changed' });
  expect(await readRepairDraft(store, 'me', { ...visit, assetId: 'different' })).toMatchObject({ status: 'changed' });
  expect(await readRepairDraft(store, 'me', { ...visit, kind: 'job' })).toBeNull();
});

it('protects unfinished work on expiry and across shared-phone account changes', async () => {
  const { store, cache } = await setup();
  await wipeTenantData(store, null);
  await cache.putMeta(cacheOwnerKey, 'other');
  expect(await readRepairDraft(store, 'other', visit)).toBeNull();
  expect(await readRepairDraft(store, 'me', visit)).toBeNull();
  await expect(writeRepairDraft(store, 'me', visit, null)).resolves.toBe(false);
  await cache.putMeta(cacheOwnerKey, 'me');
  expect(await readRepairDraft(store, 'me', visit)).toMatchObject({ status: 'ready' });
  await wipeTenantData(store, 'me');
  await cache.putMeta(cacheOwnerKey, 'me');
  expect(await readRepairDraft(store, 'me', visit)).toBeNull();
});

it('hands off to the queued report only after the local transaction commits', async () => {
  const { store, cache, outbox } = await setup();
  const closing = { id: 'close', resourceId: 's', method: 'POST' as const, path: '/v1/sessions/s/close', body: { fix_record: { id: 'report' } } };
  await store.db.execAsync("CREATE TRIGGER busy BEFORE INSERT ON outbox_mutations BEGIN SELECT RAISE(ABORT, 'busy'); END;");
  await expect(outbox.enqueue(closing)).rejects.toThrow('busy');
  expect(await cache.draftCount()).toBe(1);
  await store.db.execAsync('DROP TRIGGER busy');
  await outbox.enqueue(closing);
  expect(await cache.draftCount()).toBe(0);
  expect(await outbox.pending(1)).toMatchObject([{ id: 'close' }]);
});
