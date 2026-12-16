import { Cache } from '@/offline/cache';
import { cacheOwnerKey, prepare, wipeTenantData } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';
import { Outbox } from '@/offline/outbox';

import { emptyFix, rowKey } from './fixForm';
import { carrySymptom, discardRepairDraft, readRepairDraft, readRepairIndex, writeRepairDraft, type RepairContext } from './repairDraftStore';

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

it('offers the original manual report only for the same unit when switching to a suggestion', async () => {
  const { store } = await setup();
  const manual = { ...visit, proposal: null };
  await writeRepairDraft(store, 'me', manual, repair);
  expect(await readRepairDraft(store, 'me', visit)).toMatchObject({
    status: 'manual-draft', after: null, form: { action: 'Replaced it' },
  });
  expect(await readRepairDraft(store, 'me', { ...visit, assetId: 'new-unit' })).toMatchObject({ status: 'changed' });
  expect(await readRepairDraft(store, 'me', manual)).toMatchObject({ status: 'ready', after: 6.2 });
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
  const reviewed = (await readRepairDraft(store, 'me', visit))!.snapshot;
  await wipeTenantData(store, null);
  await cache.putMeta(cacheOwnerKey, 'other');
  expect(await readRepairDraft(store, 'other', visit)).toBeNull();
  expect(await readRepairDraft(store, 'me', visit)).toBeNull();
  await expect(discardRepairDraft(store, 'me', visit, reviewed)).resolves.toBe(false);
  await cache.putMeta(cacheOwnerKey, 'me');
  expect(await readRepairDraft(store, 'me', visit)).toMatchObject({ status: 'ready' });
  await wipeTenantData(store, 'me');
  await cache.putMeta(cacheOwnerKey, 'me');
  expect(await readRepairDraft(store, 'me', visit)).toBeNull();
});

it('discards only the exact reviewed repair, including follow-up and destination', async () => {
  const { store } = await setup();
  const reviewed = (await readRepairDraft(store, 'me', visit))!.snapshot;
  const other = { ...visit, id: 'other' };
  await writeRepairDraft(store, 'me', other, repair);
  expect(await discardRepairDraft(store, 'me', other, reviewed)).toBe(false);
  expect((await readRepairDraft(store, 'me', other))?.after).toBe(6.2);
  await writeRepairDraft(store, 'me', visit, { ...repair, after: 7.8 });
  expect(await discardRepairDraft(store, 'me', visit, reviewed)).toBe(false);
  const current = (await readRepairDraft(store, 'me', visit))!;
  expect(current.after).toBe(7.8);
  const remove = () => discardRepairDraft(store, 'me', visit, current.snapshot);
  expect(await Promise.all([remove(), remove()])).toEqual([true, false]);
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

const manual: RepairContext = { kind: 'job', id: 'job', assetId: 'unit', proposal: null, evidence: null };

it('keeps a saved report separate when a lead reopens the same unit, including after a second repair', async () => {
  const { store } = await setup();
  await writeRepairDraft(store, 'me', manual, { ...repair, after: null });
  const reopened = { ...manual, fixCount: 1 };
  const job = { id: manual.id, fix_record_ids: ['previous'] };
  expect(await readRepairDraft(store, 'me', reopened)).toMatchObject({ status: 'reopened', form: { action: 'Replaced it' } });
  expect(await carrySymptom(store, 'me', job, 'unit', null, 'New symptom')).toEqual({ kind: 'changed' });
  expect(await readRepairDraft(store, 'me', manual)).toMatchObject({ status: 'ready', form: { symptom: '' } });
  await discardRepairDraft(store, 'me', reopened, (await readRepairDraft(store, 'me', reopened))!.snapshot);
  expect(await carrySymptom(store, 'me', job, 'unit', null, 'New symptom')).toEqual({ kind: 'ready' });
  const restart = await prepare(store.db);
  expect(await readRepairDraft(restart, 'me', reopened)).toMatchObject({ status: 'ready', form: { symptom: 'New symptom' } });
  expect(await readRepairDraft(restart, 'me', { ...reopened, fixCount: 2 })).toMatchObject({ status: 'reopened' });
});

it('carries the confirmed issue into a manual report even after reopening offline', async () => {
  const { store } = await setup();
  await expect(carrySymptom(store, 'me', manual, 'unit', 'R410A', ' Air stops ')).resolves.toEqual({ kind: 'ready' });
  expect(await readRepairDraft(store, 'me', manual)).toMatchObject({
    status: 'ready', after: null, form: { symptom: 'Air stops', unitRefrigerant: 'R410A', parts: [] },
  });
  expect(await readRepairIndex(store, 'me')).toEqual({ job: { job: 'manual' }, session: { s: 'guided' } });
});

it('requires a choice between descriptions and never replaces a newer symptom or the rest of the report', async () => {
  const { store } = await setup();
  await writeRepairDraft(store, 'me', manual, { ...repair, after: null });
  const apply = (text: string, replace?: string) => carrySymptom(store, 'me', manual, 'unit', null, text, replace);
  expect(await apply('Prior issue')).toEqual({ kind: 'ready' });
  expect(await apply('Current issue')).toEqual({ kind: 'choose', previous: 'Prior issue' });
  expect(await apply('Newer issue', 'Prior issue')).toEqual({ kind: 'ready' });
  expect(await apply('Current issue', 'Prior issue')).toEqual({ kind: 'choose', previous: 'Newer issue' });
  expect(await readRepairDraft(store, 'me', manual)).toMatchObject({
    form: { symptom: 'Newer issue', notes: repair.form.notes, parts: [{ part_number: 'FL-123' }], pendingCode: 'E4' },
  });
});

it('keeps the draft tied to one technician and unit during handoff', async () => {
  const { store, cache } = await setup();
  await writeRepairDraft(store, 'me', manual, { ...repair, after: null });
  expect(await carrySymptom(store, 'me', manual, 'another', null, 'Different issue')).toEqual({ kind: 'changed' });
  expect(await readRepairDraft(store, 'me', manual)).toMatchObject({ form: { symptom: '' } });
  await cache.putMeta(cacheOwnerKey, 'other');
  expect(await carrySymptom(store, 'me', manual, 'unit', null, 'Different issue')).toEqual({ kind: 'unavailable' });
  await cache.putMeta(cacheOwnerKey, 'me');
  expect(await readRepairDraft(store, 'me', manual)).toMatchObject({ form: { symptom: '' } });
});

it('restores the separate reason and test entry after restart', async () => {
  const { store } = await setup();
  const form = { ...repair.form, service_result: 'restored' as const, verification: 'Ran quietly',
    verificationFor: 'restored' as const, otherVerification: 'Could not start' };
  await writeRepairDraft(store, 'me', visit, { ...repair, form });
  expect((await readRepairDraft(store, 'me', visit))?.form).toMatchObject({
    verification: 'Ran quietly', verificationFor: 'restored', otherVerification: 'Could not start',
  });
});

it('retains the service result only for the same unit, proposal and check', async () => {
  const { store } = await setup();
  const form = { ...repair.form, service_result: 'restored' as const };
  await writeRepairDraft(store, 'me', visit, { ...repair, form });
  expect((await readRepairDraft(store, 'me', visit))?.form.service_result).toBe('restored');
  for (const changed of [{ assetId: 'another' }, { evidence: 'new-reading' }, { proposal: 99 }]) {
    const draft = await readRepairDraft(store, 'me', { ...visit, ...changed });
    expect(draft?.form.service_result).toBeUndefined();
    expect(draft?.form.action).toBe(form.action);
  }
});
