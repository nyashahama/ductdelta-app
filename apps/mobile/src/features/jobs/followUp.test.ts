import { Cache } from '@/offline/cache';
import { cacheOwnerKey, prepare } from '@/offline/database';
import { readDraftIndex } from '@/offline/draftIndex';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { customerPlan, deletePlan, readPlan, savePlan, type PlanDraft } from './followUp';

const job = '01999724-7596-7707-8a20-fd53f31d5cb1';
const draft = {
  version: 10, asset: 'unit', key: '01999724-7596-7707-8a20-fd53f31d5cb2',
  input: { result: 'awaiting_part', summary: 'Fan is off', next_action: 'Order the motor', owner_id: 'me', update_by: '2030-02-01' },
} satisfies PlanDraft;

it('recovers an unsent plan and retry key on restart without exposing a different account or deleting newer edits', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'me');
  await cache.putMeta(cacheOwnerKey, 'me');
  await savePlan(store, 'me', job, draft);
  expect(await readPlan(await prepare(store.db), 'me', job)).toEqual(draft);
  expect(await readDraftIndex(store, 'me')).toMatchObject([{ target: { kind: 'follow-up', id: job } }]);
  const newer = { ...draft, key: '01999724-7596-7707-8a20-fd53f31d5cb3', input: { ...draft.input, update_by: '2030-0' } };
  await savePlan(store, 'me', job, newer);
  await deletePlan(store, 'me', job, draft);
  expect(await readPlan(store, 'me', job)).toEqual(newer);
  await cache.putMeta(cacheOwnerKey, 'other');
  expect(await readPlan(store, 'me', job)).toBeNull();
  expect(await readPlan(store, 'other', job)).toBeNull();
  await expect(savePlan(store, 'me', job, draft)).rejects.toThrow();
});

it('limits customer text to the confirmed result, work, next step and update date', () => {
  const pending = { ...draft.input, owner_name: 'Private', serial: '123', site: 'Test', owner_active: true, reference: '456', job_id: job };
  expect(customerPlan(pending)).toBe('Waiting for a part. Fan is off\nNext step: Order the motor\nWe’ll update you by 2030-02-01.');
});
