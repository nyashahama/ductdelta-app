import { QueryClient } from '@tanstack/react-query';

import type { Asset, FixRecord, Job, JobDetail, SessionWithEvents } from '@/api/schemas';
import { repairDraftKey } from '@/features/fix/repairDraftStore';
import { readingDraftKey } from '@/features/session/readingDraftStore';

import { Cache } from './cache';
import { cacheOwnerKey, prepare, wipeTenantData } from './database';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox, type Submission } from './outbox';
import { rememberSessionStart, saveReceipt } from './receipts';
import { siteDraftKey } from './siteDrafts';
import { SyncEngine } from './sync';
import { readVisit } from './visitRead';

const now = '2026-12-12T12:00:00Z';
const job: Job = { id: 'j', reported_fault: 'Fan stopped', assigned_to: 'alex', status: 'open', opened_at: now, version: 1 };
const asset: Asset = { id: 'a', manufacturer_text: 'Example', model_text: 'AR48', site_id: 'site', has_manuals: true, version: 1 };
const session: SessionWithEvents = { id: 's', job_id: 'j', created_at: now, status: 'active', step_count: 1,
  events: [{ id: 'before', kind: 'symptom', seq: 1, actor: 'tech', created_at: now, payload: { v: 1, text: 'Fan stopped' } }] };

const fix: FixRecord = {
  id: 'fix', session_id: 's', job_id: 'j', asset_id: 'a', root_cause: 'Worn bearing', action: 'Replaced fan', symptom: 'Noise',
  confirmed_at: now, confirmed_by: 'alex', editable_until: now, outcome: 'pending', fsm_summary: 'Checked fan', parts_used: [], refrigerant: [], version: 1,
};

async function setup() {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'alex');
  await cache.putMeta(cacheOwnerKey, 'alex');
  const outbox = new Outbox(store, 'alex');
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  async function replay(input: Partial<Submission>, body: unknown, beforeSend?: () => Promise<void>) {
    const engine = new SyncEngine({
      outbox, isOnline: () => true, schedule: () => () => undefined,
      transport: {
        createUpload: jest.fn(), put: jest.fn(),
        sync: async ([m]) => [{ id: m!.id, status: 200, body }],
      },
      saveResult: (db, row, result) => saveReceipt(client, 'alex', db, row, result),
    });
    await outbox.enqueue({ id: 'change', method: 'POST', path: '/v1/jobs', resourceId: 'j', body: { id: 'j' }, ...input });
    await beforeSend?.();
    await engine.trigger('start');
    return new Cache(await prepare(store.db), 'alex');
  }
  return { cache, client, outbox, replay, store };
}

function eventBody({ id, kind, payload }: { id: string; kind: string; payload: object }) {
  return { id, kind, payload };
}

const startPosition = {
  session: { id: session.id, job_id: job.id, created_at: now, status: 'active' as const, step_count: 0 },
  event: session.events[0], position: 'pending' as const,
};
const startJob: JobDetail = {
  ...job, asset_id: asset.id, asset,
  session: { id: 'old', job_id: job.id, status: 'abandoned', created_at: '2026-12-10T12:00:00Z' },
  ended_diagnoses: [{ id: 'old', job_id: job.id, ended_at: '2026-12-11T10:00:00Z', reason: 'wrong_asset' }],
};

it('opens the confirmed restart from disk when no following read succeeds', async () => {
  const { cache, client, store } = await setup();
  client.setQueryData(['job', 'j'], startJob);
  await cache.put('cached_jobs', job.id, startJob);
  await cache.putDoc('jobs:me', { items: [job] });
  const saved = await rememberSessionStart(client, store, 'alex', startJob, startPosition, new AbortController().signal);
  expect(saved).toBe('saved');
  const reopened = new Cache(await prepare(store.db), 'alex');
  const updated = { ...startJob, status: 'in_progress', session: startPosition.session };
  expect(await reopened.get('cached_jobs', job.id)).toMatchObject(updated);
  expect(await reopened.get('cached_sessions', session.id)).toMatchObject({ events: [startPosition.event] });
  expect(await reopened.getDoc('jobs:me')).toMatchObject({ items: [{ id: job.id, status: 'in_progress' }] });
  expect(client.getQueryData(['job', job.id])).toMatchObject(updated);
  expect(client.getQueryData(['session', session.id])).toMatchObject({ events: [startPosition.event] });
});

it('keeps a more complete log when the server resumes an existing diagnosis', async () => {
  const { cache, client, store } = await setup();
  const event = { ...session.events[0], kind: 'note', seq: 2, id: 'note' };
  await cache.put('cached_jobs', job.id, { ...startJob, session });
  await cache.put('cached_sessions', session.id, { ...session, events: [...session.events, event] });
  expect(await rememberSessionStart(client, store, 'alex', startJob, startPosition, new AbortController().signal)).toBe('saved');
  expect(client.getQueryData(['session', session.id])).toMatchObject({ events: [...session.events, event], step_count: 1 });
});

it.each(['account', 'assignment', 'asset', 'job ID', 'newer visit', 'closed', 'revoked', 'left'])(
  'does not publish a late start after a change to %s', async change => {
    const { cache, client, store } = await setup();
    const current = { ...startJob };
    const controller = new AbortController();
    if (change === 'asset') current.asset_id = 'other';
    if (change === 'assignment') current.assigned_to = 'other';
    if (change === 'closed') current.status = 'closed';
    if (change === 'newer visit') current.session = { ...session, id: 'later', created_at: '2026-12-12T15:16:00Z' };
    if (change !== 'revoked') await cache.put('cached_jobs', job.id, current);
    if (change === 'left') controller.abort();
    if (change === 'account') await cache.putMeta(cacheOwnerKey, 'another-user');
    const position = change === 'job ID' ? { ...startPosition, session: { ...startPosition.session, job_id: 'other' } } : startPosition;
    expect(await rememberSessionStart(client, store, 'alex', startJob, position, controller.signal)).toBe('changed');
    expect(client.getQueryData(['job', 'j'])).toBeUndefined();
    expect(client.getQueryData(['session', 's'])).toBeUndefined();
    expect(await store.db.getFirstAsync('SELECT id FROM cached_sessions WHERE id=?', ['s'])).toBeNull();
  },
);

it('rolls both start records back on a storage failure and reports that the offline copy failed', async () => {
  const { cache, client, store } = await setup();
  await cache.put('cached_jobs', job.id, startJob);
  await store.db.execAsync("CREATE TRIGGER full BEFORE INSERT ON cached_jobs BEGIN SELECT RAISE(ABORT, 'full'); END;");
  expect(await rememberSessionStart(client, store, 'alex', startJob, startPosition, new AbortController().signal)).toBe('storage');
  expect(await cache.get('cached_sessions', session.id)).toBeNull();
  expect(await cache.get('cached_jobs', job.id)).toMatchObject(startJob);
  expect(client.getQueryData(['job', job.id])).toBeUndefined();
});

it('keeps accepted work on Day and in job details without a single successful refetch', async () => {
  const { cache, client, outbox, replay } = await setup();
  await cache.putDoc('jobs:anyone', { items: [{ ...job, id: 'other' }], next_cursor: 'more' });
  client.setQueryData(['jobs', 'me'], { pages: [{ items: [] }], pageParams: [null] });
  const reopened = await replay({}, job);
  expect(await outbox.all()).toEqual([]);
  expect(await reopened.getDoc('jobs:me')).toMatchObject({ items: [job] });
  expect(await reopened.getDoc('jobs:anyone')).toMatchObject({ items: [job, { id: 'other' }], next_cursor: 'more' });
  expect(await reopened.get('cached_jobs', 'j')).toMatchObject(job);
  expect(client.getQueryData(['job', 'j'])).toMatchObject(job);
  expect(client.getQueryData(['jobs', 'me'])).toMatchObject({ pages: [{ items: [job] }] });
});

it('shows a cancellation receipt in downloaded service history after going offline', async () => {
  const { cache, client, replay } = await setup();
  const history = [{ job_id: job.id, opened_at: now, can_open_job: true, status: 'open', job_version: 1 }];
  const unit = { ...asset, history };
  const linked = { ...job, asset_id: asset.id, asset };
  await cache.put('cached_assets', asset.id, unit);
  await cache.put('cached_jobs', job.id, linked);
  client.setQueryData(['asset', asset.id], unit);
  const reopened = await replay({ path: '/v1/jobs/j/cancel', body: {} }, {
    ...linked, status: 'cancelled', closed_at: now, version: 2,
  });
  const current = { history: [{ status: 'cancelled', job_version: 2 }] };
  expect(client.getQueryData(['asset', asset.id])).toMatchObject(current);
  expect(await reopened.savedUnit(asset.id)).toMatchObject(current);
});

it('keeps the selected unit if the connection drops immediately after the assignment receipt', async () => {
  const { cache, replay } = await setup();
  await cache.put('cached_jobs', job.id, job);
  const selected = { ...asset, serial: '123', site_name: 'Shop', site_address: '22 Green St', site_version: 4 };
  const reopened = await replay({
    method: 'PATCH', path: '/v1/jobs/j', body: { asset_id: asset.id }, unitPreview: selected,
  }, { ...job, version: 2, asset_id: asset.id });
  expect(await reopened.get('cached_jobs', job.id)).toMatchObject({ asset: selected });
  expect(await reopened.savedUnit(asset.id)).toMatchObject({ ...selected, _offline: { partial: true } });
});

it('retains a newer site from a selection when the saved unit is the same revision', async () => {
  const { cache, replay, store } = await setup();
  const earlier = { ...asset, site_name: 'Shop', site_address: '22 Green St', site_version: 1 };
  await cache.put('cached_assets', asset.id, { ...earlier, history: [] });
  await store.db.runAsync('UPDATE cached_assets SET updated_at = ?', ['2026-11-30T12:30:00Z']);
  const selected = { ...earlier, site_address: '23 Green St', site_version: 2 };
  await cache.put('cached_jobs', job.id, job);
  const reopened = await replay({
    method: 'PATCH', path: '/v1/jobs/j', body: { asset_id: asset.id }, unitPreview: selected,
  }, { ...job, version: 2, asset_id: asset.id });
  expect(await reopened.get('cached_jobs', job.id)).toMatchObject({ asset: selected });
  expect(await reopened.get('cached_assets', asset.id)).toMatchObject({ ...earlier, history: [] });
  expect(await reopened.savedUnit(asset.id)).toMatchObject({
    ...selected, history: [{ job_id: job.id, job_version: 2, status: 'open', can_open_job: true }],
  });
});

it('ignores a local preview when the server confirms a different unit', async () => {
  const { replay } = await setup();
  const reopened = await replay({
    method: 'PATCH', path: '/v1/jobs/j', body: { asset_id: 'other' }, unitPreview: asset,
  }, { ...job, version: 2, asset_id: 'other' });
  expect((await reopened.get<JobDetail>('cached_jobs', job.id))?.asset).toBeNull();
});

it('keeps the right unit, version and assignment when acknowledgements arrive out of date', async () => {
  const { cache, replay } = await setup();
  await cache.put('cached_jobs', 'j', { ...job, asset: { ...asset, id: 'old' }, asset_id: 'old' });
  await cache.putDoc('jobs:me', { items: [job] });
  await cache.putDoc('jobs:anyone:second', { items: [job] });
  await replay({ path: '/v1/assets', resourceId: 'a', body: asset }, asset);
  const linked = { ...job, version: 3, asset_id: 'a', assigned_to: 'another' };
  const reopened = await replay({ path: '/v1/jobs/j', method: 'PATCH' }, linked);
  expect(await reopened.get('cached_jobs', 'j')).toMatchObject({ ...linked, asset });
  expect(await reopened.getDoc('jobs:me')).toMatchObject({ items: [] });
  expect(await reopened.getDoc('jobs:anyone:second')).toMatchObject({ items: [linked] });
  await replay({ path: '/v1/jobs/j', method: 'PATCH' }, { ...job, version: 2 });
  expect(await reopened.get('cached_jobs', 'j')).toMatchObject({ ...linked, asset });
});

it('saves a confirmed session event and a close-out with the repair, job and unit history', async () => {
  const { cache, client, replay } = await setup();
  const active = { ...job, asset, asset_id: 'a', status: 'in_progress', session, fix_record_ids: ['first'] };
  await cache.put('cached_jobs', 'j', active);
  await cache.put('cached_assets', 'a', { ...asset, history: [{ job_id: 'j', opened_at: now, status: 'in_progress' }] });
  await cache.put('cached_sessions', 's', session);
  await cache.putDoc('jobs:me', { items: [active] });
  const event = { ...session.events[0], id: 'new', kind: 'answer', seq: 2, payload: { v: 1, text: 'No' } };
  const reopened = await replay({ path: '/v1/sessions/s/events', resourceId: 's', body: eventBody(event) }, { session, event, position: 'pending' });
  expect((await reopened.get<SessionWithEvents>('cached_sessions', 's'))?.events).toEqual([...session.events, event]);
  expect(client.getQueryData(['session', 's'])).toMatchObject({ events: [...session.events, event] });
  await replay({ path: '/v1/sessions/s/close', resourceId: 's' }, fix);
  expect(await reopened.getDoc('fix:fix')).toMatchObject(fix);
  expect(await reopened.get<JobDetail>('cached_jobs', 'j')).toMatchObject({ status: 'closed', fix_record_id: 'fix', fix_record_ids: ['fix', 'first'], session: { status: 'closed' } });
  expect(await reopened.getDoc('jobs:me')).toMatchObject({ items: [{ status: 'closed' }] });
  expect(await reopened.get('cached_assets', 'a')).toMatchObject({
    history: [{ status: 'closed', root_cause: 'Worn bearing', fix_record_id: 'fix', session_id: 's' }],
  });
  expect(await reopened.get('cached_sessions', 's')).toMatchObject({ status: 'closed' });
  expect(client.getQueryData(['fix-record', 'fix'])).toMatchObject(fix);
});

it('updates the saved workday even if a detail read has already seen the close', async () => {
  const { cache, replay } = await setup();
  const closed = { ...job, asset_id: 'a', status: 'closed', version: 3, fix_record_id: 'fix', fix_record_ids: ['fix'] };
  await cache.put('cached_jobs', 'j', closed);
  await cache.putDoc('jobs:me', { items: [job] });
  await cache.putMeta(repairDraftKey('alex', 'job', 'j'), { notes: 'Replaced motor' });
  const saved = await replay({ path: '/v1/jobs/j/close', resourceId: 'j' }, { ...fix, session_id: null });
  expect(await saved.get('cached_jobs', 'j')).toMatchObject(closed);
  expect(await saved.getMeta(repairDraftKey('alex', 'job', 'j'))).toBeNull();
  expect(await saved.getDoc('jobs:me')).toMatchObject({ items: [{ status: 'closed' }] });
});

it('acknowledges a lost close reply without closing a reopened visit or deleting its new draft', async () => {
  const { cache, client, outbox, replay } = await setup();
  const active = { ...job, asset_id: 'a', status: 'in_progress', version: 3,
    session: { ...session, id: 'next' }, fix_record_id: 'fix', fix_record_ids: ['fix'] };
  const history = [{ job_id: 'j', opened_at: now, status: 'in_progress', fix_record_id: 'fix', session_id: 'next' }];
  await cache.put('cached_jobs', 'j', active);
  await cache.put('cached_assets', 'a', { ...asset, history });
  client.setQueryData(['job', 'j'], active);
  const draft = repairDraftKey('alex', 'job', 'j');
  await cache.putMeta(draft, { notes: 'Visit after callback' });
  const saved = await replay({ path: '/v1/sessions/s/close', resourceId: 's' }, fix);
  expect((await outbox.status()).pending).toBe(0);
  expect(await saved.getDoc('fix:fix')).toMatchObject(fix);
  expect(await saved.get('cached_jobs', 'j')).toMatchObject(active);
  expect(client.getQueryData(['job', 'j'])).toMatchObject(active);
  expect(await saved.get('cached_assets', 'a')).toMatchObject({ history });
  expect(await saved.getMeta(draft)).toEqual({ notes: 'Visit after callback' });
});

it('leaves the latest repair first if a previous close is replayed after a second visit', async () => {
  const { cache, replay } = await setup();
  const latest = { ...job, asset_id: 'a', status: 'closed', version: 5, fix_record_id: 'last', fix_record_ids: ['last', 'fix'] };
  const history = [{ job_id: 'j', opened_at: now, status: 'closed', fix_record_id: 'last', root_cause: 'Loose bracket' }];
  await cache.put('cached_jobs', 'j', latest);
  await cache.put('cached_assets', 'a', { ...asset, history });
  const saved = await replay({ path: '/v1/sessions/s/close', resourceId: 's' }, fix);
  expect(await saved.getDoc('fix:fix')).toMatchObject(fix);
  expect(await saved.get('cached_jobs', 'j')).toMatchObject(latest);
  expect(await saved.get('cached_assets', 'a')).toMatchObject({ history });
});

it('keeps a later report revision when the server repeats the original close response', async () => {
  const { cache, client, replay } = await setup();
  const updated = { ...fix, root_cause: 'Loose pulley', version: 2 };
  await cache.putDoc('fix:fix', updated);
  client.setQueryData(['fix-record', 'fix'], updated);
  await cache.put('cached_assets', 'a', { ...asset, history: [
    { job_id: 'j', opened_at: now, status: 'closed', root_cause: updated.root_cause, fix_record_id: 'fix' },
  ] });
  const saved = await replay({ path: '/v1/sessions/s/close', resourceId: 's' }, fix);
  expect(await saved.getDoc('fix:fix')).toMatchObject(updated);
  expect(client.getQueryData(['fix-record', 'fix'])).toMatchObject(updated);
  expect(await saved.get('cached_assets', 'a')).toMatchObject({ history: [{ root_cause: 'Loose pulley' }] });
});

it('rolls the cache and deletion back together when local storage fails', async () => {
  const { store, cache, client, outbox, replay } = await setup();
  await store.db.execAsync("CREATE TRIGGER busy BEFORE DELETE ON outbox_mutations BEGIN SELECT RAISE(ABORT, 'busy'); END;");
  await replay({}, job);
  expect(await cache.get('cached_jobs', 'j')).toBeNull();
  expect(client.getQueryData(['job', 'j'])).toBeUndefined();
  expect(await outbox.status()).toEqual({ pending: 1, needsAttention: 0, lastSyncedAt: null });
});

it.each([{ ...job, id: 'mismatch' }, { id: 'j' }])(
  'applies a separate job after an unreadable confirmation for the first one: %p', async invalid => {
    const { cache, client, outbox } = await setup();
    const other = { ...job, id: 'other' };
    const sent: string[][] = [];
    const engine = new SyncEngine({
      outbox, isOnline: () => true, schedule: () => () => undefined,
      transport: {
        createUpload: jest.fn(), put: jest.fn(),
        sync: async rows => {
          sent.push(rows.map(row => row.id));
          return rows.map(row => ({
            id: row.id, status: 201, body: row.id === other.id ? other : sent.length === 1 ? invalid : job,
          }));
        },
      },
      saveResult: (db, row, result) => saveReceipt(client, 'alex', db, row, result),
    });
    for (const { id } of [job, other]) {
      await outbox.enqueue({ id, resourceId: id, method: 'POST', path: '/v1/jobs', body: { id } });
    }
    await engine.trigger('start');
    expect(await cache.get('cached_jobs', job.id)).toBeNull();
    expect(await cache.get('cached_jobs', other.id)).toMatchObject(other);
    expect(client.getQueryData(['job', other.id])).toMatchObject(other);
    expect(await outbox.pending(2)).toMatchObject([{ id: job.id, attempts: 1 }]);
    expect(engine.snapshot()).toMatchObject({ phase: 'backoff', pending: 1, needsAttention: 0 });
    await engine.trigger('manual');
    expect(sent).toEqual([[job.id, other.id], [job.id]]);
    expect(await cache.get('cached_jobs', job.id)).toMatchObject(job);
    expect(await outbox.all()).toEqual([]);
  },
);

it('does not drop the original mutation on a malformed or mismatched success receipt', async () => {
  const { cache, outbox, replay } = await setup();
  await replay({}, { ...job, id: 'wrong' });
  expect(await cache.get('cached_jobs', 'wrong')).toBeNull();
  expect(await outbox.status()).toEqual({ pending: 1, needsAttention: 0, lastSyncedAt: null });
});

const reading = {
  id: 'measurement', kind: 'reading',
  payload: { v: 1, for_card_seq: 2, quantity: { value: 5, unit: 'A' }, confirmed_out_of_range: false },
};
const recorded = { ...reading, seq: 3, actor: 'tech', actor_user_id: 'alex', created_at: now };

it.each([
  undefined, { ...recorded, id: 'other' }, { ...recorded, kind: 'skip' },
  { ...recorded, actor: 'system' }, { ...recorded, actor_user_id: 'someone-else' },
  { ...recorded, seq: 1 }, { ...recorded, seq: 2.5 }, { ...recorded, seq: 4 },
  { ...recorded, payload: { ...reading.payload, for_card_seq: 4 } },
])('keeps both reading drafts and the original send when a receipt does not match: %p', async event => {
  const { cache, client, outbox, replay } = await setup();
  const key = (seq: number) => readingDraftKey('alex', 's', seq);
  const note = { ...recorded, id: 'later', seq: 4, kind: 'note', payload: { v: 1, text: 'Checked' } };
  const before = { ...session, events: [...session.events, note] };
  await cache.put('cached_sessions', 's', before);
  await cache.putMeta(key(2), { cardSeq: 2, text: '5' });
  await cache.putMeta(key(4), { cardSeq: 4, text: '6' });
  const cached = await cache.get('cached_sessions', 's');
  const input = { path: '/v1/sessions/s/events', resourceId: 's', body: reading };
  const reopened = await replay(input, { session, event, position: 'pending' });
  await outbox.recover();
  expect(await outbox.pending(1)).toMatchObject([{ id: 'change', body_json: JSON.stringify(reading) }]);
  expect(await reopened.get('cached_sessions', 's')).toEqual(cached);
  expect(client.getQueryData(['session', 's'])).toBeUndefined();
  expect(await reopened.getMeta(key(2))).toMatchObject({ text: '5' });
  expect(await reopened.getMeta(key(4))).toMatchObject({ text: '6' });
});

it.each([
  { id: 'another' }, { kind: 'conclusion_accepted' }, { payload: { v: 1, card_seq: 5 } },
])('retains a rejection when the reply confirms a different decision or step: %p', async changed => {
  const { cache, outbox, replay } = await setup();
  const concluded = { ...session, status: 'concluded' };
  await cache.put('cached_sessions', 's', concluded);
  const event = { ...recorded, kind: 'conclusion_rejected', payload: { v: 1, card_seq: 2 }, ...changed };
  await replay({
    path: '/v1/sessions/s/conclusion', resourceId: 's',
    body: { event_id: recorded.id, decision: 'reject', card_seq: 2 },
  }, { session, event, position: 'pending' });
  expect(await outbox.status()).toMatchObject({ pending: 1 });
  expect(await cache.get('cached_sessions', 's')).toMatchObject(concluded);
});

it('retires the recorded reading draft but leaves a draft on a later card alone', async () => {
  const { cache, replay } = await setup();
  await cache.put('cached_sessions', 's', session);
  const key = readingDraftKey('alex', 's');
  const event = { ...session.events[0], id: 'answer', seq: 3, kind: 'reading', payload: { v: 1, for_card_seq: 2, quantity: { value: 5, unit: 'A' } } };
  const answer = () => replay({ path: '/v1/sessions/s/events', resourceId: 's', body: eventBody(event) }, { session, event, position: 'pending' });
  await cache.putMeta(key, { cardSeq: 2, text: '5' });
  await answer();
  expect(await cache.getMeta(key)).toBeNull();
  await cache.putMeta(key, { cardSeq: 4, text: '6' });
  await answer();
  expect(await cache.getMeta(key)).toMatchObject({ cardSeq: 4 });
});

it('clears only the submitted step on replay and only this visit on confirmed abandonment', async () => {
  const { cache, replay } = await setup();
  const key = (seq: number, id = 's') => readingDraftKey('alex', id, seq);
  await cache.putMeta(key(2), { cardSeq: 2, text: '5' });
  await cache.putMeta(key(4), { cardSeq: 4, text: '10' });
  await cache.putMeta(key(7), { cardSeq: 7, text: '13' });
  await cache.putMeta(key(4, 'other-s'), { cardSeq: 4, text: '20' });
  const event = { ...session.events[0], id: 'answer', seq: 5, kind: 'skip', payload: { v: 1, for_card_seq: 4, reason: 'No access' } };
  await replay({ path: '/v1/sessions/s/events', resourceId: 's', body: eventBody(event) }, { session, event, position: 'pending' });
  expect(await cache.getMeta(key(4))).toBeNull();
  expect(await cache.getMeta(key(2))).toMatchObject({ text: '5' });
  expect(await cache.getMeta(key(7))).toMatchObject({ text: '13' });
  await replay({ resourceId: 's', path: '/v1/sessions/s/abandon' }, { ...session, status: 'abandoned', events: null });
  expect(await cache.draftCount()).toBe(1);
  expect(await cache.getMeta(key(4, 'other-s'))).toMatchObject({ text: '20' });
});

it('keeps a confirmed close when earlier job and session reads finish after replay', async () => {
  const { cache, client, replay } = await setup();
  const open = { ...job, asset_id: asset.id, session, status: 'in_progress', fix_record_ids: [] };
  await cache.put('cached_jobs', 'j', open);
  await cache.put('cached_sessions', 's', session);
  client.setQueryData(['job', 'j'], open);
  client.setQueryData(['session', 's'], session);
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const readingJob = readVisit(cache, client, ['job', 'j'], async () => { await wait; return open; });
  const readingSession = readVisit(cache, client, ['session', 's'], async () => { await wait; return session; });
  const reopened = await replay({ path: '/v1/sessions/s/close', resourceId: 's' }, fix);
  expect(client.getQueryData(['job', 'j'])).toMatchObject({ status: 'closed' });
  release();
  const [visible, diagnosis] = await Promise.all([readingJob, readingSession]);
  const closed = { status: 'closed', fix_record_id: 'fix', session: { status: 'closed' } };
  expect(await reopened.get('cached_jobs', 'j')).toMatchObject(closed);
  expect(await reopened.get('cached_sessions', 's')).toMatchObject({ status: 'closed' });
  expect(visible).toMatchObject(closed);
  expect(diagnosis.status).toBe('closed');
});

it('retains an acknowledged answer offline when a late session snapshot lacks it', async () => {
  const { cache, client, replay } = await setup();
  await cache.put('cached_sessions', 's', session);
  client.setQueryData(['session', 's'], session);
  const note = { ...session.events[0], seq: 2, id: 'note', kind: 'note', payload: { v: 1, text: 'Checked the filter' } };
  const result = await readVisit(cache, client, ['session', 's'], async () => {
    await replay({ path: '/v1/sessions/s/events', resourceId: 's', body: eventBody(note) }, { session, event: note, position: 'pending' });
    expect(client.getQueryData(['session', 's'])).toMatchObject({ events: [...session.events, note] });
    return session;
  });
  expect((await cache.get<SessionWithEvents>('cached_sessions', 's'))?.events).toEqual([...session.events, note]);
  expect(result.events).toEqual([...session.events, note]);
});

it('fills a stream gap from a late read without dropping the following card', async () => {
  const { cache, client } = await setup();
  client.setQueryData(['session', 's'], session);
  const answer = { ...session.events[0]!, seq: 2, id: 'reading', kind: 'reading' as const };
  const card = { ...session.events[0]!, seq: 3, id: 'stream-3', kind: 'step_card' as const };
  const result = await readVisit(cache, client, ['session', 's'], async () => {
    client.setQueryData(['session', 's'], { ...session, step_count: 2, events: [...session.events, card] });
    return { ...session, events: [...session.events, answer] };
  });
  const expected = { ...session, step_count: 2, events: [...session.events, answer, card] };
  expect(result).toEqual(expected);
  expect(await cache.get('cached_sessions', 's')).toMatchObject(expected);
});

it('keeps the recovered event offline when a card is saved as the read waits to write', async () => {
  const { cache, client } = await setup();
  client.setQueryData(['session', 's'], session);
  const answer = { ...session.events[0]!, seq: 2, id: 'answer', kind: 'note' as const };
  const card = { ...session.events[0]!, seq: 3, id: 'stream-3', kind: 'step_card' as const };
  const save = cache.put.bind(cache);
  jest.spyOn(cache, 'put').mockImplementationOnce((...args) => {
    const read = save(...args);
    const streamed = { ...session, events: [...session.events, card] };
    client.setQueryData(['session', 's'], streamed);
    void save('cached_sessions', 's', streamed);
    return read;
  });
  const result = await readVisit(cache, client, ['session', 's'], async () => ({
    ...session, events: [...session.events, answer],
  }));
  const combined = [...session.events, answer, card];
  expect(result.events).toEqual(combined);
  expect((await cache.get<SessionWithEvents>('cached_sessions', 's'))?.events).toEqual(combined);
});

it('allows a later lead reopen to supersede a close while reading', async () => {
  const { cache, client } = await setup();
  client.setQueryData(['job', 'j'], job);
  const reopened = { ...job, status: 'in_progress', version: 3 };
  const latest = await readVisit(cache, client, ['job', 'j'], async () => {
    client.setQueryData(['job', 'j'], { ...job, status: 'closed', version: 2 });
    return reopened;
  });
  expect(latest).toEqual(reopened);
  expect(await cache.get('cached_jobs', 'j')).toMatchObject(reopened);
});

it('preserves an edit committed while the old report is waiting to write', async () => {
  const { cache, client } = await setup();
  const edited = { ...fix, version: 2, root_cause: 'Worn motor bearing' };
  client.setQueryData(['fix-record', fix.id], fix);
  const save = cache.putDoc.bind(cache);
  jest.spyOn(cache, 'putDoc').mockImplementationOnce((...args) => {
    // Queue the receipt first. It publishes when its transaction commits.
    void save('fix:fix', edited).then(() => client.setQueryData(['fix-record', fix.id], edited));
    return save(...args);
  });
  expect(await readVisit(cache, client, ['fix-record', fix.id], async () => fix)).toEqual(edited);
  expect(await cache.getDoc('fix:fix')).toMatchObject(edited);
});

it('does not undo a confirmed close when a newer step arrives before the close response', async () => {
  const { cache, client } = await setup();
  client.setQueryData(['session', 's'], session);
  const card = { ...session.events[0]!, seq: 2, id: 'stream-2', kind: 'step_card' as const };
  const result = await readVisit(cache, client, ['session', 's'], async () => {
    client.setQueryData(['session', 's'], { ...session, events: [...session.events, card] });
    return { ...session, status: 'closed' as const };
  });
  expect(result).toMatchObject({ status: 'closed', events: [...session.events, card] });
  expect(await cache.get('cached_sessions', 's')).toMatchObject({ status: 'closed' });
});

it.each([
  ['abandoned', 'job'],
  ['closed', 'transcript'],
] as const)('keeps a diagnosis %s when an earlier note is acknowledged after the %s refresh', async (status, source) => {
  const { cache, client, outbox, replay } = await setup();
  const ended = { ...session, step_count: 3, status };
  const note = { ...session.events[0]!, id: 'note', kind: 'note' as const, seq: 2 };
  const reopened = await replay({
    path: '/v1/sessions/s/events', resourceId: 's', body: eventBody(note),
  }, { session, event: note, position: 'pending' }, async () => {
    await cache.put('cached_jobs', job.id, {
      ...job, status: status === 'closed' ? 'closed' : 'in_progress',
      session: source === 'job' ? ended : session,
    });
    await cache.put('cached_sessions', session.id, source === 'transcript' ? ended : session);
  });
  expect(await outbox.all()).toEqual([]);
  const header = { id: session.id, status, step_count: 3 };
  expect(await reopened.get('cached_sessions', session.id)).toMatchObject({ ...header, events: [...session.events, note] });
  expect(await reopened.get('cached_jobs', job.id)).toMatchObject({ session: header });
  expect(client.getQueryData(['session', session.id])).toMatchObject(header);
  expect(client.getQueryData(['job', job.id])).toMatchObject({ session: header });
});

it('accepts a corrected conclusion without borrowing an earlier diagnosis’s final state', async () => {
  const { cache, replay } = await setup();
  const earlier = { ...session, id: 'first', status: 'abandoned' };
  await cache.put('cached_jobs', job.id, { ...job, status: 'in_progress', session: earlier });
  await cache.put('cached_sessions', session.id, { ...session, status: 'concluded' });
  const event = { ...session.events[0]!, id: 'correction', kind: 'conclusion_rejected', seq: 3, payload: { v: 1, card_seq: 2 } };
  const reopened = await replay({
    path: '/v1/sessions/s/conclusion', resourceId: 's',
    body: { event_id: event.id, decision: 'reject', card_seq: 2 },
  }, { session, event, position: 'pending' });
  expect(await reopened.get('cached_sessions', 's')).toMatchObject({ status: 'active', events: [...session.events, event] });
  expect(await reopened.get('cached_jobs', job.id)).toMatchObject({ session: earlier });
});

it('never reopens a closed job when an old event is acknowledged again', async () => {
  const { cache, replay } = await setup();
  await cache.put('cached_jobs', 'j', { ...job, status: 'closed', fix_record_id: 'saved' });
  await cache.put('cached_sessions', 's', { ...session, status: 'closed' });
  const event = { ...session.events[0]!, id: 'note', seq: 2, kind: 'note' };
  await replay({ path: '/v1/sessions/s/events', resourceId: 's', body: eventBody(event) },
    { session: { ...session, status: 'closed' }, event, position: 'closed' });
  expect(await cache.get('cached_sessions', 's')).toMatchObject({ events: [...session.events, event] });
  expect(await cache.get('cached_jobs', 'j')).toMatchObject({ status: 'closed', fix_record_id: 'saved' });
});

it.each([
  { asset_id: 'different-unit', id: 'fix' },
  { asset_id: 'a', id: 'different-report' },
])('cannot retire a close-out using another repair or unit: %p', async returned => {
  const { cache, replay, outbox } = await setup();
  await cache.put('cached_jobs', job.id, { ...job, asset_id: 'a' });
  await replay({ path: '/v1/jobs/j/close', body: { expected_asset_id: 'a', fix_record: { id: 'fix' } } }, {
    ...returned, job_id: 'j', root_cause: 'Worn bearing', action: 'Replaced fan', symptom: 'Noise',
    confirmed_at: now, confirmed_by: 'alex', editable_until: now, outcome: 'pending', fsm_summary: 'Checked fan', parts_used: [], refrigerant: [], version: 1,
  });
  expect(await cache.get('cached_jobs', job.id)).toMatchObject({ status: 'open' });
  expect(await cache.getDoc('fix:' + returned.id)).toBeNull();
  expect(await outbox.status()).toMatchObject({ pending: 1 });
});

it('checks the created entity ID even when a site and a unit share the job’s dependency ID', async () => {
  const { replay, cache, outbox } = await setup();
  await replay({ path: '/v1/sites', resourceId: 'j', body: { id: 'site' } }, { id: 'site', name: 'Depot', version: 1 });
  await replay({ path: '/v1/assets', resourceId: 'j', body: { id: 'a' } }, asset);
  expect(await cache.getDoc('sites')).toMatchObject({ items: [{ name: 'Depot' }] });
  expect(await cache.get('cached_assets', 'a')).toMatchObject(asset);
  expect(await outbox.all()).toEqual([]);
});

it('uses address corrections in an unfinished site choice without moving new sites', async () => {
  const { cache, replay } = await setup();
  const site = { kind: 'existing' as const, id: 'site', name: 'Kitchens', address: '4 Test Lane', version: 3 };
  await cache.rememberDirectory('sites', [{ ...site, version: 2, address: '1 Test Lane' }]);
  const reopened = await replay({ siteDraft: site }, job);
  expect((await reopened.siteDrafts()).j?.address).toBe('4 Test Lane');
  await reopened.rememberDirectory('sites', [{ id: 'site', version: 4, name: 'Main Kitchen', address: null }]);
  expect((await reopened.siteDrafts()).j).toMatchObject({ name: 'Main Kitchen', address: null });
});

it('preserves an unfinished site choice on this phone until the unit is linked or the job is cancelled', async () => {
  const { store, cache, replay } = await setup();
  const site = { kind: 'new' as const, name: 'Test Kitchen', address: '2 Orchard Lane' };
  await replay({ siteDraft: site }, job);
  const restored = new Cache(await prepare(store.db), 'alex');
  expect(await restored.siteDrafts()).toEqual({ j: site });
  expect(await cache.draftCount()).toBe(1);
  expect(await new Cache(store, 'someone-else').siteDrafts()).toEqual({});
  await replay({ method: 'PATCH', path: '/v1/jobs/j', body: { asset_id: 'a' } }, { ...job, version: 2, asset_id: 'a' });
  expect(await restored.siteDrafts()).toEqual({});
  await replay({ resourceId: 'second', body: { id: 'second' }, siteDraft: site }, { ...job, id: 'second' });
  await replay({ path: '/v1/jobs/second/cancel', resourceId: 'second', body: {} },
    { ...job, id: 'second', status: 'cancelled', version: 2 });
  expect(await restored.siteDrafts()).toEqual({});
  expect(await cache.draftCount()).toBe(0);
});

it('discards a rejected new job’s local site and keeps the other job’s site', async () => {
  const { cache, outbox } = await setup();
  const site = { kind: 'existing' as const, name: 'Bakery', id: 'b' };
  for (const id of ['j', 'k']) {
    await outbox.enqueue({ id, resourceId: id, method: 'POST', path: '/v1/jobs', body: { id }, siteDraft: site });
  }
  await outbox.needsAttention('j', 403, null, 'Rejected');
  await outbox.discard('j');
  expect(await cache.siteDrafts()).toEqual({ k: site });
});

it('retires only the matching unfinished repair after abandoning a diagnosis or cancelling a job', async () => {
  const { cache, replay } = await setup();
  for (const [kind, id] of [['session', 's'], ['job', 'j'], ['job', 'other']] as const) {
    await cache.putMeta(repairDraftKey('alex', kind, id), { notes: 'unfinished' });
  }
  await replay({ resourceId: 's', path: '/v1/sessions/s/abandon' },
    { ...session, status: 'abandoned', events: null });
  expect(await cache.getMeta(repairDraftKey('alex', 'session', 's'))).toBeNull();
  expect(await cache.draftCount()).toBe(2);
  await replay({ resourceId: 'j', path: '/v1/jobs/j/cancel' }, { ...job, status: 'cancelled', version: 2 });
  expect(await cache.getMeta(repairDraftKey('alex', 'job', 'j'))).toBeNull();
  expect(await cache.getMeta(repairDraftKey('alex', 'job', 'other'))).toEqual({ notes: 'unfinished' });
});

const equipment = { id: 'a', manufacturer_text: 'Example', model_text: 'AR48', serial: 'OLD-123' };
const endVisit = {
  resourceId: 's', path: '/v1/sessions/s/abandon',
  body: { event_id: 'end', reason: 'escalated', note: 'Lead on the way' },
};
const ending = { id: 'end', kind: 'abandoned', seq: 2, actor: 'tech', created_at: now,
  payload: { v: 1, reason: 'escalated', note: 'Lead on the way' } };

it.each(['events', 'index'])('keeps a prior safety report in the offline job after ending the visit from %s', async source => {
  const { cache, replay } = await setup();
  const report = { id: 'risk', kind: 'skip', seq: 3, actor: 'tech', created_at: now,
    payload: { v: 1, reason: 'unsafe', for_card_seq: 2, note: 'Private evidence' } };
  const link = { id: 's', job_id: 'j', ended_at: now, reason: 'escalated', safety_reported: true };
  const events = source === 'events' ? [...session.events, report] : session.events;
  await cache.put('cached_sessions', 's', { ...session, events });
  await cache.put('cached_jobs', 'j', { ...job, session, ended_diagnoses: source === 'index' ? [link] : [] });
  const saved = await replay(endVisit, { ...session, status: 'abandoned', event: { ...ending, seq: 4 } });
  const stored = await saved.get<JobDetail>('cached_jobs', 'j');
  expect(stored?.ended_diagnoses).toEqual([link]);
});

it('preserves the end index and live session through a restart and late replies', async () => {
  const { cache, replay } = await setup();
  const previous = { id: 'old', job_id: job.id, ended_at: '2026-12-11T10:11:00Z', reason: 'other' };
  const index = [{ id: session.id, job_id: job.id, ended_at: now, reason: 'escalated' }, previous];
  const receipt = { ...session, status: 'abandoned', event: ending };
  const next = { ...session, id: 'new', created_at: '2026-12-12T13:00:00Z' };
  await cache.put('cached_sessions', 's', session);
  await cache.put('cached_jobs', 'j', { ...job, session, ended_diagnoses: [previous] });
  await replay(endVisit, receipt);
  await replay({ path: '/v1/sessions', resourceId: 'new', body: { id: 'new', job_id: 'j' } },
    { session: next, position: 'pending' });
  const after = { session: { id: 'new', status: 'active' }, ended_diagnoses: index };
  expect(await cache.get('cached_jobs', 'j')).toMatchObject(after);
  await replay(endVisit, receipt);
  expect(await cache.get('cached_jobs', 'j')).toMatchObject(after);
  await replay({ path: '/v1/sessions', resourceId: 's', body: { id: 's', job_id: 'j' } },
    { session, position: 'pending' });
  expect(await cache.get('cached_jobs', 'j')).toMatchObject(after);
  const forgotten = { ...session, id: 'old' };
  await replay({ path: '/v1/sessions', resourceId: 'old', body: { id: 'old', job_id: 'j' } },
    { session: forgotten, position: 'pending' });
  expect(await cache.get('cached_sessions', 'old')).toMatchObject({ status: 'abandoned' });
  expect(await cache.get('cached_jobs', 'j')).toMatchObject(after);
});

it('keeps one confirmed ending and original serial without another fetch, even after a late event receipt', async () => {
  const { cache, client, outbox, replay } = await setup();
  await cache.put('cached_sessions', 's', session);
  await cache.put('cached_jobs', 'j', { ...job, session, asset_id: 'replacement' });
  const note = { ...session.events[0]!, id: 'note', seq: 2, kind: 'note' };
  const event = { ...ending, seq: 3 };
  const receipt = { ...session, events: null, status: 'abandoned', equipment_at_start: equipment, event };
  const expected = { status: 'abandoned', equipment_at_start: equipment, events: [...session.events, event] };
  for (let i = 0; i < 2; i++) {
    const reopened = await replay(endVisit, receipt);
    expect(await reopened.get('cached_sessions', 's')).toMatchObject(expected);
    expect(client.getQueryData(['session', 's'])).toMatchObject(expected);
    expect(await reopened.get('cached_jobs', 'j')).toMatchObject({
      asset_id: 'replacement', session: { status: 'abandoned' },
      ended_diagnoses: [{ id: 's', job_id: 'j', ended_at: now, reason: 'escalated' }],
    });
    expect(await outbox.all()).toEqual([]);
  }
  await replay({ resourceId: 's', path: '/v1/sessions/s/events', body: eventBody(note) },
    { session, event: note, position: 'pending' });
  expect(await outbox.all()).toEqual([]);
  expect(await cache.get('cached_sessions', 's')).toMatchObject({ ...expected, events: [...session.events, note, event] });
});

it.each([
  { id: 'someone-else' }, { actor_user_id: 'other' }, { kind: 'note' }, { seq: 1 },
  { payload: { v: 1, reason: 'other' } }, { payload: { v: 1, reason: 'escalated', note: 'Other visit' } },
])(
  'keeps the end request when the server sends a different ending %o', async changed => {
    const { cache, replay, outbox } = await setup();
    await cache.put('cached_sessions', 's', session);
    await replay(endVisit, { ...session, status: 'abandoned', event: { ...ending, ...changed } });
    await outbox.recover();
    expect(await outbox.pending(1)).toMatchObject([{ id: 'change', path: endVisit.path }]);
    expect(await cache.get('cached_sessions', 's')).toMatchObject(session);
  },
);

it('keeps the end request queued if the server answers for a different session or one that is still active', async () => {
  for (const invalid of [session, { ...session, id: 'wrong', status: 'abandoned' }]) {
    const { cache, outbox, replay } = await setup();
    await cache.put('cached_sessions', 's', session);
    await replay({ resourceId: 's', path: '/v1/sessions/s/abandon' }, invalid);
    await outbox.recover();
    expect(await outbox.pending(1)).toMatchObject([{ id: 'change', path: '/v1/sessions/s/abandon' }]);
    expect(await cache.get('cached_sessions', 's')).toMatchObject({ status: 'active' });
  }
});

it('clears finished job drafts when a queued diagnosis closes after sign-in expiry erased the job cache', async () => {
  const { cache, replay, store, outbox } = await setup();
  await cache.put('cached_jobs', job.id, { ...job, asset, session });
  await cache.putMeta(repairDraftKey('alex', 'job', 'j'), { symptom: 'Noise' });
  await cache.putMeta(siteDraftKey('alex', 'j'), { name: 'Office' });
  await cache.putMeta(repairDraftKey('alex', 'job', 'other'), { symptom: 'Cold' });
  await cache.putMeta(repairDraftKey('blair', 'job', 'j'), { symptom: 'Unrelated' });
  const reopened = await replay({
    path: '/v1/sessions/s/close', resourceId: 's', body: { fix_record: { id: fix.id } },
  }, fix, async () => {
    await wipeTenantData(store, null);
    await cache.putMeta(cacheOwnerKey, 'alex');
    expect(await cache.get('cached_jobs', 'j')).toBeNull();
    expect(await cache.draftCount()).toBe(3);
  });
  expect(await outbox.all()).toEqual([]);
  expect(await reopened.getDoc('fix:fix')).toMatchObject(fix);
  expect(await reopened.draftCount()).toBe(1);
  expect(await reopened.getMeta(repairDraftKey('alex', 'job', 'other'))).toEqual({ symptom: 'Cold' });
  const blair = await store.db.getFirstAsync<{ n: number }>(
    "SELECT COUNT(*) AS n FROM sync_meta WHERE key = ?", [repairDraftKey('blair', 'job', 'j')]);
  expect(blair?.n).toBe(1);
});

it('does not accept a session close that names a different job from the saved visit', async () => {
  const { cache, replay, outbox } = await setup();
  await cache.put('cached_sessions', session.id, session);
  await cache.put('cached_jobs', 'other', { ...job, id: 'other' });
  await cache.putMeta(repairDraftKey('alex', 'job', 'other'), { symptom: 'Cold' });
  await replay({ path: '/v1/sessions/s/close', resourceId: 's', body: { fix_record: { id: fix.id } } },
    { ...fix, job_id: 'other' });
  expect(await outbox.status()).toMatchObject({ pending: 1 });
  expect(await cache.get('cached_sessions', session.id)).toMatchObject({ status: 'active' });
  expect(await cache.get('cached_jobs', 'other')).toMatchObject({ status: 'open' });
  expect(await cache.getDoc('fix:fix')).toBeNull();
  expect(await cache.getMeta(repairDraftKey('alex', 'job', 'other'))).toEqual({ symptom: 'Cold' });
});
