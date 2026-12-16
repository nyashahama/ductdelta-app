import { isUuidV7 } from '@/api/ids';

import { Cache } from './cache';
import { cacheOwnerKey, prepare } from './database';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox } from './outbox';

jest.mock('./files', () => ({ fileExists: () => true }));

const fix = {
  id: 'report', root_cause: 'Loose grille', action: 'Secured grille', service_result: 'restored',
  notes: 'Verification: Test failed.\nAsk lead\nPrivate line', accepted_brain_conclusion: false, fault_codes: ['A4'],
  parts_used: [{ part_number: 'SC-10', quantity: 2 }], refrigerant: [{ refrigerant: 'R-410A', recovered_lb: 0.25, charged_lb: 0 }],
};
const measured = 'Repair check (step 3, ref 5): 1 Pa before, 2 Pa after.\n';
const correction = { result: 'restored' as const, verification: 'No vibration\n after two cycles' };

async function refusal(session = false, notes = fix.notes) {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta(cacheOwnerKey, 'tech');
  const outbox = new Outbox(store, 'tech');
  const path = session ? '/v1/sessions/visit/close' : '/v1/jobs/visit/close';
  const body = {
    ...(!session && { expected_asset_id: 'unit', expected_fix_count: 2 }),
    fix_record: { ...fix, notes: (session ? measured : '') + notes, accepted_brain_conclusion: session },
  };
  await outbox.enqueue({ id: 'first', idempotencyKey: 'first', resourceId: 'visit', path, method: 'POST', body });
  await outbox.needsAttention('first', 422, { code: 'validation' }, 'Check the result.');
  const reviewed = JSON.stringify(body);
  return { store, cache, outbox, body, path, change: { correction: { ...correction, reviewed } } };
}

it.each([false, true])('replaces the refused check once, preserving the visit, reading and all other fields (guided %s)', async session => {
  const { outbox, body, path, change } = await refusal(session);
  expect(await outbox.retry('first')).toBe(false);
  expect(await Promise.all([outbox.retry('first', change), outbox.retry('first', change)])).toEqual([true, false]);
  const [row] = await outbox.pending(1);
  expect(row).toMatchObject({ path, resource_id: 'visit', status: 'pending', last_error: null, last_status_code: null });
  expect(isUuidV7(row!.id)).toBe(true);
  expect(row!.idempotency_key).toBe(row!.id);
  const sent = JSON.parse(row!.body_json);
  expect(isUuidV7(sent.fix_record.id)).toBe(true);
  expect(sent).toEqual({ ...body, fix_record: { ...body.fix_record, id: sent.fix_record.id,
    notes: (session ? measured : '') + 'Verification: No vibration after two cycles\nAsk lead\nPrivate line' } });
  expect(await outbox.all()).toHaveLength(1);
});

it('requires a new check or a reason and leaves the refused entry intact on stale or invalid edits', async () => {
  const { outbox, cache, change } = await refusal(true);
  const before = await outbox.all();
  for (const patch of [{ reviewed: '{}' }, { verification: '' }, { verification: 'Test failed.' },
    { verification: 'N/A', result: 'unverified' as const }, { verification: 'x'.repeat(501) }]) {
    expect(await outbox.retry('first', { correction: { ...change.correction, ...patch } })).toBe(false);
  }
  await cache.putMeta(cacheOwnerKey, 'other');
  expect(await outbox.retry('first', change)).toBe(false);
  await cache.putMeta(cacheOwnerKey, 'tech');
  expect(await outbox.all()).toEqual(before);
  const unverified = { ...change.correction, result: 'unverified' as const, verification: 'Access ended' };
  expect(await outbox.retry('first', { correction: unverified })).toBe(true);
  const row = (await outbox.pending(1))[0]!;
  expect(JSON.parse(row.body_json).fix_record).toMatchObject({
    service_result: 'unverified', notes: measured + 'Verification: Access ended\nAsk lead\nPrivate line',
  });
});

it('leaves unrelated errors, conflicts, long notes and attachments untouched', async () => {
  for (const kind of ['valid', 'stale', 'overflow', 'attachment']) {
    const notes = kind === 'overflow' ? 'Verification: Test failed.\n' + 'x'.repeat(3972)
      : kind === 'valid' ? 'Verification: Normal operation' : fix.notes;
    const { outbox, store, change } = await refusal(false, notes);
    if (kind === 'stale') await outbox.needsAttention('first', 409, { code: 'conflict' }, 'Reopened');
    if (kind === 'attachment') await store.db.execAsync(`INSERT INTO local_attachments
      (local_ref, mutation_id, kind, content_type, local_uri, bytes, created_at)
      VALUES ('local://file','first','photo','image/jpeg','file:///attachment',2,'2026-12-15')`);
    const before = await outbox.all();
    expect(await outbox.retry('first', change)).toBe(false);
    expect(await outbox.all()).toEqual(before);
  }
});
