import { Cache } from '@/offline/cache';
import { cacheOwnerKey, prepare } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';
import { Outbox } from '@/offline/outbox';

import { moveEarlierRepair } from './earlierRepairStore';
import { emptyFix } from './fixForm';
import { discardRepairDraft, readRepairDraft, writeRepairDraft } from './repairDraftStore';

const tech = { id: 'me', role: 'tech' as const };
const job = { kind: 'job' as const, id: 'job', assetId: 'unit', proposal: null, evidence: null };
const visit = { ...job, kind: 'session' as const, id: 'visit' };
const session = { id: visit.id, job_id: job.id, status: 'active', created_at: '2026-12-12T08:00:00Z' };
const record = { id: job.id, asset_id: 'unit', session, assigned_to: tech.id, status: 'in_progress',
  version: 3, opened_at: '2026-12-12T07:30:00Z' };
const draft = { form: { ...emptyFix('R410A'), action: 'Replaced filter', notes: 'Bring a spare', pendingCode: 'E7',
  parts: [{ key: 'old', part_number: 'F-2', description: 'Filter', quantity: '2' }] }, after: null };

async function setup() {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, tech.id);
  await cache.putMeta(cacheOwnerKey, tech.id);
  await cache.put('cached_jobs', job.id, record);
  await cache.put('cached_sessions', visit.id, session);
  await writeRepairDraft(store, tech.id, job, draft);
  const reviewed = await readRepairDraft(store, tech.id, job);
  const move = () => moveEarlierRepair(store, tech, job.id, visit.id, 'unit', reviewed!.form);
  return { store, cache, move };
}

it('moves the reviewed job report to this diagnosis as a manual report exactly once', async () => {
  const { store, move } = await setup();
  expect(await Promise.all([move(), move()])).toEqual([true, false]);
  expect(await readRepairDraft(store, tech.id, job)).toBeNull();
  const restart = await prepare(store.db);
  expect(await readRepairDraft(restart, tech.id, visit)).toMatchObject({
    status: 'ready', after: null, form: { action: 'Replaced filter', notes: 'Bring a spare', pendingCode: 'E7',
      parts: [{ part_number: 'F-2', quantity: '2' }] },
  });
  expect(await new Outbox(restart, tech.id).all()).toHaveLength(0);
});

it('never overwrites a newer diagnosis report or moves notes changed after review', async () => {
  const { store, move } = await setup();
  const newer = { ...draft, form: { ...draft.form, action: 'Changed on another screen' } };
  await writeRepairDraft(store, tech.id, visit, newer);
  expect(await move()).toBe(false);
  expect((await readRepairDraft(store, tech.id, visit))?.form.action).toBe(newer.form.action);
  await discardRepairDraft(store, tech.id, visit, (await readRepairDraft(store, tech.id, visit))!.snapshot);
  await writeRepairDraft(store, tech.id, job, newer);
  expect(await move()).toBe(false);
  expect((await readRepairDraft(store, tech.id, job))?.form.action).toBe(newer.form.action);
});

it.each(['unit', 'unit details', 'later repair', 'assignee', 'visit', 'closed', 'pending', 'account'])('stops at a change of %s after review', async change => {
  const { store, cache, move } = await setup();
  if (change === 'unit') await cache.put('cached_jobs', job.id, { ...record, asset_id: 'new-unit' });
  if (change === 'unit details') await cache.put('cached_jobs', job.id, { ...record, asset: {
    id: 'other', site_id: 'site', manufacturer_text: 'Example', model_text: 'F12', has_manuals: false, version: 1,
  } });
  if (change === 'later repair') await cache.put('cached_jobs', job.id, { ...record, fix_record_id: 'fix', fix_record_ids: ['fix'] });
  if (change === 'assignee') await cache.put('cached_jobs', job.id, { ...record, assigned_to: 'other' });
  if (change === 'visit') await cache.put('cached_jobs', job.id, { ...record, session: { ...session, id: 'later' } });
  if (change === 'closed') await cache.put('cached_sessions', visit.id, { ...session, status: 'closed' });
  if (change === 'pending') await new Outbox(store, tech.id).enqueue({
    id: 'abandon', method: 'POST', resourceId: visit.id, path: '/v1/sessions/visit/abandon', body: {},
  });
  if (change === 'account') await cache.putMeta(cacheOwnerKey, 'other');
  expect(await move()).toBe(false);
  if (change === 'account') await cache.putMeta(cacheOwnerKey, tech.id);
  expect(await readRepairDraft(store, tech.id, visit)).toBeNull();
  expect((await readRepairDraft(store, tech.id, job))?.form.action).toBe(draft.form.action);
});
