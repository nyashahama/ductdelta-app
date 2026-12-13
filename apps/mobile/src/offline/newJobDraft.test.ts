import { Cache } from './cache';
import { cacheOwnerKey, prepare, wipeTenantData } from './database';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox } from './outbox';

const id = '01999724-7596-7707-8a20-fd53f31d5999';
const draft = {
  id, fault: 'Warm after lunch.\nPoor airflow',
  site: { kind: 'new' as const, name: 'West End Laundry', address: '61 West Lane' },
};
const submission = {
  id, method: 'POST' as const, path: '/v1/jobs', resourceId: id,
  body: { id, reported_fault: draft.fault }, siteDraft: draft.site,
};

async function setup() {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'alex');
  await cache.putMeta(cacheOwnerKey, 'alex');
  return { store, cache, outbox: new Outbox(store, 'alex') };
}

it('recovers an unsubmitted job after restarting without ever queuing it', async () => {
  const { store, cache, outbox } = await setup();
  await Promise.all([cache.saveNewJobDraft({ ...draft, site: null }), cache.saveNewJobDraft(draft)]);
  const restarted = new Cache(await prepare(store.db), 'alex');
  expect(await restarted.newJobDraft()).toEqual(draft);
  expect(await outbox.all()).toEqual([]);
  expect(await restarted.draftCount()).toBe(1);
  await restarted.saveNewJobDraft({ id, fault: '  ', site: null });
  expect(await restarted.newJobDraft()).toBeNull();
  expect(await restarted.draftCount()).toBe(0);
});

it('checks the saved address, site and current technician before starting over', async () => {
  const { cache, outbox } = await setup();
  await cache.saveNewJobDraft(draft);
  const updated = { ...draft, site: { ...draft.site, address: '3 North Way' } };
  await cache.saveNewJobDraft(updated);
  expect(await cache.discardNewJobDraft(draft)).toEqual({ state: 'changed', draft: updated });
  await cache.putMeta(cacheOwnerKey, 'other');
  expect(await cache.discardNewJobDraft(updated)).toEqual({ state: 'unavailable' });
  await cache.putMeta(cacheOwnerKey, 'alex');
  expect(await cache.newJobDraft()).toEqual(updated);
  expect(await cache.discardNewJobDraft(updated)).toEqual({ state: 'cleared' });
  expect(await cache.newJobDraft()).toBeNull();
  expect(await outbox.all()).toEqual([]);
});

it('refreshes an existing site before clearing the job whose address was reviewed', async () => {
  const { cache } = await setup();
  const site = { kind: 'existing' as const, id: 'west', name: 'Laundry', version: 1, address: '1 Old Street' };
  await cache.saveNewJobDraft({ ...draft, site });
  await cache.rememberDirectory('sites', [{ id: site.id, version: 2, name: 'Laundry', address: '23 Main Road' }]);
  const current = (await cache.newJobDraft())!;
  expect(await cache.discardNewJobDraft({ ...draft, site })).toEqual({ state: 'changed', draft: current });
  expect(await cache.discardNewJobDraft(current)).toEqual({ state: 'cleared' });
  expect(await cache.newJobDraft()).toBeNull();
});

it('transfers only the matching draft and site to a queued job in one transaction', async () => {
  const { store, cache, outbox } = await setup();
  await cache.saveNewJobDraft(draft);
  await outbox.enqueue({ ...submission, id: 'other', resourceId: 'other', body: { id: 'other' }, siteDraft: null });
  expect(await cache.newJobDraft()).toEqual(draft);
  await expect(outbox.enqueue({ ...submission, id: 'other' })).rejects.toThrow();
  expect(await cache.newJobDraft()).toEqual(draft);
  expect(await cache.siteDrafts()).toEqual({});
  await outbox.enqueue(submission);
  const restarted = new Cache(await prepare(store.db), 'alex');
  expect(await restarted.newJobDraft()).toBeNull();
  expect(await restarted.siteDrafts()).toEqual({ [id]: draft.site });
  expect(JSON.parse((await outbox.get(id))!.body_json)).toEqual(submission.body);
});

it('opens an existing site at the latest saved address without displacing another draft', async () => {
  const { cache } = await setup();
  const site = { kind: 'existing' as const, id: 'west', name: 'Laundry', version: 1, address: '1 Old Street' };
  await cache.saveNewJobDraft({ ...draft, site });
  await cache.rememberDirectory('sites', [{ id: site.id, version: 2, name: 'Laundry', address: '23 Main Road' }]);
  const another = { ...draft, id: '01999724-7596-7707-8a20-fd53f31d5888' };
  expect(await cache.saveNewJobDraft(another)).toBe(false);
  await cache.saveNewJobDraft({ ...another, fault: '', site: null });
  expect(await cache.newJobDraft()).toMatchObject({ id, site: { id: site.id, version: 2, address: '23 Main Road' } });
});

it('preserves the draft for its owner on expiry, then removes it on explicit sign-out', async () => {
  const { store, cache } = await setup();
  await cache.saveNewJobDraft(draft);
  await wipeTenantData(store, null);
  const other = new Cache(store, 'sam');
  await other.putMeta(cacheOwnerKey, 'sam');
  expect(await other.newJobDraft()).toBeNull();
  expect(await cache.newJobDraft()).toBeNull();
  expect(await cache.saveNewJobDraft({ ...draft, fault: 'Late callback' })).toBe(false);
  await wipeTenantData(store, 'sam');
  await cache.putMeta(cacheOwnerKey, 'alex');
  expect(await cache.newJobDraft()).toEqual(draft);
  await wipeTenantData(store, 'alex');
  await cache.putMeta(cacheOwnerKey, 'alex');
  expect(await cache.newJobDraft()).toBeNull();
});
