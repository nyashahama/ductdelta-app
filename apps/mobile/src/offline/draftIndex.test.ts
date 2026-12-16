import { emptyFix } from '@/features/fix/fixForm';
import { writeRepairDraft } from '@/features/fix/repairDraftStore';
import { writeReadingDraft } from '@/features/session/readingDraftStore';

import { Cache } from './cache';
import { cacheOwnerKey, prepare, wipeTenantData } from './database';
import { readDraftIndex } from './draftIndex';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox } from './outbox';
import { siteDraftKey } from './siteDrafts';
import { draftPrefix } from './workOwner';

const job = '0190a6e4-0000-7000-8000-000000000001';
const session = '0190a6e4-0000-7000-8000-000000000002';
const nextJob = '0190a6e4-0000-7000-8000-000000000003';
const other = '0190a6e4-0000-7000-8000-000000000004';

async function setup() {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'me');
  await cache.putMeta(cacheOwnerKey, 'me');
  await cache.put('cached_jobs', job, {
    id: job, assigned_to: 'me', status: 'in_progress', external_ref: 'WO-110', asset_id: 'unit',
    session: { id: session, job_id: job }, asset: {
      id: 'unit', site_id: 'site', version: 1, site_name: 'Depot', site_version: 1, site_address: 'Private address',
    },
  });
  await writeReadingDraft(store, 'me', session, { cardSeq: 7, stepNumber: 3, text: '128.5', unit: 'Pa' });
  return { store, cache };
}

it('lists the owner’s unfinished forms after restart without exposing readings, faults or repair notes', async () => {
  const { store, cache } = await setup();
  const repair = { form: { ...emptyFix(null), notes: 'Private notes' }, after: null };
  const context = { assetId: 'unit', proposal: null, evidence: null };
  await writeRepairDraft(store, 'me', { ...context, kind: 'session', id: session }, repair);
  await writeRepairDraft(store, 'me', { ...context, kind: 'session', id: other, proposal: 23 }, repair);
  await writeRepairDraft(store, 'me', { ...context, kind: 'job', id: nextJob }, repair);
  await cache.saveNewJobDraft({ id: nextJob, fault: 'Private issue', site: { kind: 'new', name: 'Clinic', address: null } });
  const site = { kind: 'existing' as const, id: 'site', name: 'Depot', version: 1 };
  await new Outbox(store, 'me').enqueue({
    id: 'new', method: 'POST', path: '/v1/jobs', resourceId: other, body: {}, siteDraft: site,
  });
  await cache.putDoc('sites', { items: [{ id: 'site', name: 'West depot', version: 2 }] });
  const drafts = await readDraftIndex(await prepare(store.db), 'me');
  expect(drafts).toHaveLength(await cache.draftCount());
  expect(drafts.map(d => [d.target, d.site])).toEqual(expect.arrayContaining([
    [{ kind: 'new' }, 'Clinic'], [{ kind: 'site', id: other }, 'West depot'],
    [{ kind: 'reading', id: session, cardSeq: 7 }, 'West depot'], [{ kind: 'job-repair', id: nextJob }, null],
    [{ kind: 'session-repair', id: session, manual: true }, 'West depot'],
    [{ kind: 'session-repair', id: other, manual: false }, null],
  ]));
  expect(drafts.find(d => d.target?.kind === 'reading')).toMatchObject({ reference: 'WO-110', step: 3 });
  expect(JSON.stringify(drafts)).not.toMatch(/128\.5|Private/);
  await new Outbox(store, 'me').enqueue({ method: 'POST', id: 'close', path: `/v1/sessions/${session}/close`, resourceId: session, body: {} });
  expect((await readDraftIndex(store, 'me')).some(d => d.target?.kind === 'session-repair' && d.target.id === session)).toBe(false);
});

it('opens the earlier job draft through its active diagnosis without exposing the notes', async () => {
  const { store, cache } = await setup();
  const ctx = { kind: 'job' as const, id: job, assetId: 'unit', proposal: null, evidence: null };
  await writeRepairDraft(store, 'me', ctx, { form: { ...emptyFix(null), action: 'Private repair' }, after: null });
  const current = { id: job, status: 'in_progress', assigned_to: 'me', asset_id: 'unit',
    session: { id: session, job_id: job, status: 'active' } };
  const report = async () => (await readDraftIndex(store, 'me')).find(row => row.target?.kind === 'job-repair');
  await cache.put('cached_jobs', job, current);
  expect((await report())?.target).toEqual({ kind: 'job-repair', id: job, visit: session });
  expect(JSON.stringify(await report())).not.toContain('Private repair');
  for (const invalid of [{ ...current.session, status: 'abandoned' }, { ...current.session, job_id: 'different' }]) {
    await cache.put('cached_jobs', job, { ...current, session: invalid });
    expect((await report())?.target).toEqual({ kind: 'job-repair', id: job });
  }
  await cache.put('cached_jobs', job, { ...current, assigned_to: 'other' });
  expect((await report())?.target).toEqual({ kind: 'job-repair', id: job });
});

it('names the selected repair unit until its assignment changes or access ends', async () => {
  const { store, cache } = await setup();
  const ctx = { kind: 'job' as const, id: nextJob, assetId: 'east', proposal: null, evidence: null };
  const first = { id: 'east', site_name: 'Clinic', site_address: 'Private road', serial: 'WT-201', version: 1 };
  const second = { ...first, id: 'west', site_name: 'Warehouse', serial: 'WT-209' };
  const saveJob = (asset: typeof first, assigned_to = 'me') => cache.put('cached_jobs', nextJob, {
    id: nextJob, assigned_to, asset, asset_id: asset.id, status: 'open', external_ref: 'WO-121', opened_at: '2026-12-10T11:15:00Z',
  });
  await saveJob(first);
  await writeRepairDraft(store, 'me', ctx, { form: { ...emptyFix(null), action: 'Private repair' }, after: null });
  const item = async () => (await readDraftIndex(store, 'me')).find(d => d.target?.kind === 'job-repair');
  expect(await item()).toMatchObject({ site: 'Clinic', serial: 'WT-201', reference: 'WO-121', unitChanged: false, openedAt: '2026-12-10T11:15:00Z' });
  await saveJob(second);
  const changed = await item();
  expect(changed).toMatchObject({ site: null, serial: null, reference: 'WO-121', unitChanged: true });
  expect(JSON.stringify(changed)).not.toMatch(/Warehouse|Clinic|WT-|Private/);
  await saveJob(second, 'other');
  expect(await item()).toMatchObject({ site: null, reference: null, serial: null, unitChanged: false });
});

it('sends a draft with no linked unit to the job and names the matching saved site', async () => {
  const { store, cache } = await setup();
  await cache.put('cached_jobs', job, { id: job, assigned_to: 'me', status: 'open', asset_id: null });
  await cache.putMeta(siteDraftKey('me', job), { kind: 'existing', id: 'site', version: 1, name: 'Front desk', address: 'Private' });
  await cache.putMeta(siteDraftKey('me', other), { kind: 'new', name: 'Unrelated', address: 'Hidden' });
  const ctx = { kind: 'job' as const, id: job, assetId: 'provisional', proposal: null, evidence: null };
  await writeRepairDraft(store, 'me', ctx, { form: { ...emptyFix(), action: 'Service notes' }, after: null });
  const item = async () => (await readDraftIndex(store, 'me')).find(d => d.target?.kind === 'job-repair');
  expect(await item()).toMatchObject({ target: { kind: 'job-repair', id: job, checkUnit: true }, site: 'Front desk', serial: null });
  expect(JSON.stringify(await item())).not.toMatch(/Private|Service notes|Unrelated/);
  await cache.put('cached_jobs', job, { id: job, assigned_to: 'other', status: 'open', asset_id: null });
  expect(await item()).toMatchObject({ site: null, serial: null });
  expect((await item())?.target).toEqual({ kind: 'job-repair', id: job });
});

it('recognises a unit selected offline only for the owner and until a refusal', async () => {
  const { store } = await setup();
  const outbox = new Outbox(store, 'me');
  const selection = { id: 'west', site_name: 'Corner shop', manufacturer_text: 'Field', model_text: 'WT', serial: 'WT-301' };
  await outbox.enqueue({
    method: 'PATCH', id: 'selection', path: `/v1/jobs/${job}`, resourceId: job,
    body: { asset_id: selection.id }, unitPreview: selection,
  });
  const ctx = { kind: 'job' as const, id: job, assetId: selection.id, proposal: null, evidence: null };
  await writeRepairDraft(store, 'me', ctx, { form: emptyFix(null), after: null });
  const item = async () => (await readDraftIndex(store, 'me')).find(d => d.target?.kind === 'job-repair');
  expect(await item()).toMatchObject({ site: 'Corner shop', serial: 'WT-301', unitChanged: false });
  expect(await readDraftIndex(store, 'other')).toEqual([]);
  await outbox.needsAttention('selection', 409, null, 'Job changed');
  expect(await item()).toMatchObject({ site: null, serial: null, unitChanged: true });
});

it('preserves earlier measurements when typing and clearing another check in the same visit', async () => {
  const { store, cache } = await setup();
  const next = { cardSeq: 10, stepNumber: 4, text: '4.5', unit: 'uF' as const };
  await writeReadingDraft(store, 'me', session, next);
  expect(await cache.draftCount()).toBe(2);
  const index = () => readDraftIndex(store, 'me');
  expect((await index()).map(d => d.step)).toEqual([3, 4]);

  const outbox = new Outbox(store, 'me');
  await outbox.enqueue({
    id: 'change', resourceId: session, method: 'POST', path: `/v1/sessions/${session}/events`,
    body: { id: 'change', kind: 'reading', payload: { v: 1, for_card_seq: 10 } },
  });
  expect(await cache.draftCount()).toBe(1);
  expect(await index()).toMatchObject([{ step: 3, target: { kind: 'reading', id: session, cardSeq: 7 } }]);
  await outbox.needsAttention('change', 409, null, 'Step already answered');
  expect(await outbox.discard('change')).toEqual([]);
  expect(await cache.draftCount()).toBe(2);

  await writeReadingDraft(store, 'me', session, { ...next, text: '' });
  expect(await cache.draftCount()).toBe(1);
  expect(await readDraftIndex(await prepare(store.db), 'me')).toMatchObject([{ step: 3 }]);
});

it('drops old site and work order labels after reassignment or expiry and never reads another account’s drafts', async () => {
  const { cache, store } = await setup();
  await cache.putMeta(siteDraftKey('me', job), { kind: 'new', name: 'Former site', address: null });
  await cache.put('cached_jobs', job, { id: job, session: { id: session, job_id: job }, external_ref: 'WO-110', assigned_to: 'other', status: 'in_progress' });
  const index = await readDraftIndex(store, 'me');
  expect(index).toHaveLength(2);
  for (const item of index) expect(item).toMatchObject({ site: null, reference: null });
  await wipeTenantData(store, null);
  await cache.putMeta(cacheOwnerKey, 'other');
  expect(await readDraftIndex(store, 'me')).toEqual([]);
  expect(await readDraftIndex(store, 'other')).toEqual([]);
  await wipeTenantData(store, null);
  await cache.putMeta(cacheOwnerKey, 'me');
  const restored = await readDraftIndex(store, 'me');
  expect(restored[0]).toMatchObject({ site: null, reference: null, target: { kind: 'reading', id: session } });
  expect(restored[1]).toMatchObject({ site: null, reference: null, target: { kind: 'site', id: job } });
});

it('keeps valid work reachable next to damaged or unknown entries without making unsafe routes', async () => {
  const { cache, store } = await setup();
  await cache.putMeta(draftPrefix('me') + 'repair:session:../../job', { proposal: null });
  await store.write(db => db.runAsync('INSERT INTO sync_meta (key, value) VALUES (?, ?)', [siteDraftKey('me', job), '{']));
  const drafts = await readDraftIndex(store, 'me');
  expect(drafts).toHaveLength(3);
  expect(drafts.filter(d => d.target === null)).toHaveLength(2);
  expect(drafts.find(d => d.target)?.site).toBe('Depot');
});

it.each(['reading', 'skip'])('counts a recorded %s once through a restart and recovers the draft if the change is discarded', async kind => {
  const { cache, store } = await setup();
  const outbox = new Outbox(store, 'me');
  const event = (id: string, seq: number, type = kind) => ({
    id, resourceId: session, method: 'POST' as const, path: `/v1/sessions/${session}/events`,
    body: { id, kind: type, payload: { v: 1, for_card_seq: seq } },
  });
  await outbox.enqueue(event('prior', 4));
  await outbox.enqueue(event('note', 7, 'note'));
  await expect(outbox.enqueue(event('note', 7))).rejects.toThrow();
  expect(await cache.draftCount()).toBe(1);
  expect(await readDraftIndex(store, 'me')).toHaveLength(1);

  await outbox.enqueue(event('current', 7));
  expect(await cache.draftCount()).toBe(0);
  expect(await readDraftIndex(store, 'me')).toEqual([]);
  await outbox.markSyncing(['current']);
  await new Outbox(store, 'me').recover();
  await outbox.needsAttention('current', 409, null, 'Review the reading');
  expect(await cache.draftCount()).toBe(0);
  expect(await readDraftIndex(store, 'me')).toEqual([]);

  await outbox.discard('current');
  expect(await cache.draftCount()).toBe(1);
  expect(await readDraftIndex(store, 'me')).toMatchObject([{ target: { kind: 'reading', id: session }, step: 3 }]);
});

it('keeps a new owner’s draft separate from a queued answer with the same session and step', async () => {
  const { store, cache } = await setup();
  await new Outbox(store, 'me').enqueue({
    id: 'previous', resourceId: session, method: 'POST', path: `/v1/sessions/${session}/events`,
    body: { id: 'previous', kind: 'reading', payload: { v: 1, for_card_seq: 7 } },
  });
  await wipeTenantData(store, null);
  const otherCache = new Cache(store, 'other');
  await otherCache.putMeta(cacheOwnerKey, 'other');
  await writeReadingDraft(store, 'other', session, { cardSeq: 7, stepNumber: 3, text: '82', unit: 'Pa' });
  expect(await cache.draftCount()).toBe(0);
  expect(await otherCache.draftCount()).toBe(1);
  expect(await readDraftIndex(store, 'other')).toMatchObject([{ target: { kind: 'reading', id: session }, step: 3 }]);
});

it('never opens a damaged reading or an empty object as a recoverable draft', async () => {
  const { cache, store } = await setup();
  await cache.putMeta(draftPrefix('me') + 'reading:7:' + session, { text: '7', unit: 'bad', cardSeq: 7, savedAt: '2026-12-11T11:00:00Z' });
  await cache.putMeta(draftPrefix('me') + 'new-job', {});
  await cache.putMeta(draftPrefix('me') + 'site:' + job, {});
  await cache.putMeta(draftPrefix('me') + 'repair:job:' + job, {});
  const drafts = await readDraftIndex(store, 'me');
  expect(drafts).toHaveLength(4);
  expect(drafts.every(draft => !draft.target)).toBe(true);
  expect(await cache.draftCount()).toBe(4);
});

it('reopens a lead question or reply under its precise visit without exposing the message', async () => {
  const { store, cache } = await setup();
  await cache.putMeta(`${draftPrefix('me')}lead-question:${session}`, { id: other, recipient: job, text: 'Private question' });
  await cache.putMeta(`${draftPrefix('me')}lead-reply:${other}`, { id: other, recipient: '', text: 'Private reply' });
  const recovered = await readDraftIndex(await prepare(store.db), 'me');
  expect(recovered).toContainEqual(expect.objectContaining({ target: { kind: 'lead-question', id: session }, reference: 'WO-110' }));
  expect(recovered).toContainEqual(expect.objectContaining({ target: { kind: 'lead-reply', id: other } }));
  expect(JSON.stringify(recovered)).not.toMatch(/private/i);
  expect(await readDraftIndex(store, 'other')).toEqual([]);
});
