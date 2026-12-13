import type { JobDetail } from '@/api/schemas';
import { Cache } from '@/offline/cache';
import { cacheOwnerKey, prepare } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';
import { Outbox } from '@/offline/outbox';

import { savedVisits, visitResults } from './jobSearch';

const me = { id: 'me', role: 'tech' as const };
const lead = { ...me, role: 'lead' as const };
const site = { kind: 'new' as const, name: 'Harbor Market', address: '91 River Street' };
const job: JobDetail = {
  id: 'j', assigned_to: me.id, asset_id: 'u', reported_fault: 'Fan noise', version: 2,
  status: 'closed', opened_at: '2026-11-20T09:00:00Z', external_ref: 'WO-87',
  asset: { id: 'u', site_id: 's', site_name: 'Harbor Hotel', site_address: '15 Bay Road', manufacturer_text: 'Aurora', model_text: 'AR-52',
    serial: 'S-4870', version: 1, has_manuals: true },
};

async function setup() {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, me.id);
  const outbox = new Outbox(store, me.id);
  await cache.putMeta(cacheOwnerKey, me.id);
  await cache.put('cached_jobs', job.id, job);
  await cache.put('cached_jobs', 'other', { ...job, id: 'other', assigned_to: 'other' });
  await cache.putDoc('jobs:me:next', { items: [{ ...job, version: 1, reported_fault: 'Old issue' },
    { ...job, id: 'earlier', reported_fault: 'Heater', asset: undefined, asset_id: null, external_ref: 'OLD' }] });
  await outbox.enqueue({ id: 'add', resourceId: 'pending', path: '/v1/jobs', method: 'POST',
    siteDraft: site, body: { id: 'pending', reported_fault: 'Walk-in cooler' } });
  return { store, cache, outbox };
}

it('matches visits, earlier pages and new offline jobs once, with the newest details', async () => {
  const { store, outbox, cache } = await setup();
  const saved = await savedVisits(store, me, 'me');
  const rows = await outbox.all();
  const sites = await cache.siteDrafts();
  const find = (term: string) => visitResults(term, undefined, saved, rows, sites).map(j => j.id);
  for (const term of ['hotel', 'ar-52', ' AUrora AR-52 ', '  AUROra ', 'S-487', 'Fan noise', 'wo-87', 'BAY road']) expect(find(term)).toEqual(['j']);
  expect(find('harbor')).toEqual(['pending', 'j']);
  expect(find('Old issue')).toEqual([]);
  expect(find('Heater')).toEqual(['earlier']);
  expect(find('Walk-in')).toEqual(['pending']);
  expect(find('River street')).toEqual(['pending']);
  expect(visitResults('River Street', [], saved, rows, sites)[0]).toMatchObject({ draftAddress: site.address });
  expect(find('%')).toEqual([]);
  expect(find('')).toEqual([]);
});

it('restricts cached matches to the signed-in account and its selected scope', async () => {
  const { store } = await setup();
  expect((await savedVisits(store, me, 'anyone')).map(j => j.id)).not.toContain('other');
  expect((await savedVisits(store, lead, 'me')).map(j => j.id)).not.toContain('other');
  expect((await savedVisits(store, lead, 'anyone')).map(j => j.id)).toContain('other');
  expect(await savedVisits(store, { ...lead, id: 'new-user' }, 'anyone')).toEqual([]);
});

it('prefers authoritative online matches while retaining unsent matches from this phone', async () => {
  const { store, outbox, cache } = await setup();
  const saved = await savedVisits(store, me, 'me');
  const rows = await outbox.all();
  const sites = await cache.siteDrafts();
  expect(visitResults('harbor', [], saved, rows, sites).map(j => j.id)).toEqual(['pending']);
  const online = [{ ...job, id: 'online', reported_fault: null }];
  expect(visitResults('harbor', online, saved, rows, sites).map(j => j.id)).toEqual(['pending', 'online']);
});
