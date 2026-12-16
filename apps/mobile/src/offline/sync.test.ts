import { ApiError, ContractError, describeError, NetworkError, SaveInProgressError } from '@/api/errors';
import { uuidv7 } from '@/api/ids';
import type { SyncResult, UploadSlot } from '@/api/schemas';

import { LocalStore, migrate } from './database';
import { migrations } from './migrations';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox, type MutationInput, type OutboxRow } from './outbox';
import { backoffDelayMs, SyncEngine, trimBatch, type SyncTransport, type WireMutation } from './sync';

async function setup() {
  const db = nodeDatabase();
  await db.execAsync('PRAGMA foreign_keys = ON');
  await migrate(db);
  await db.runAsync('INSERT INTO sync_meta VALUES (?, ?)', ['owner_user_id', JSON.stringify('tech')]);
  const outbox = new Outbox(new LocalStore(db), 'tech');
  return { db, outbox };
}

it('shows only confirmed sends for the signed-in technician across a restart', async () => {
  const { db, outbox } = await setup();
  const reopened = () => engine(new Outbox(new LocalStore(db), 'tech'), transport()).e;
  const refused = engine(outbox, transport(m => ({ id: m.id, status: 409, problem: { code: 'conflict' } }))).e;
  await outbox.enqueue(mutation());
  await refused.trigger('manual');
  expect(refused.snapshot().lastSyncedAt).toBeNull();

  const at = Date.parse('2026-11-09T17:24:00Z');
  const sender = new Outbox(new LocalStore(db), 'tech', () => new Date(at));
  await sender.enqueue(mutation());
  await engine(sender, transport()).e.trigger('online');
  const resumed = reopened();
  await resumed.refreshCounts();
  expect(resumed.snapshot()).toMatchObject({ lastSyncedAt: at, pending: 0, needsAttention: 1 });
  await resumed.trigger('manual');
  expect(resumed.snapshot().lastSyncedAt).toBe(at);

  const colleague = engine(new Outbox(new LocalStore(db), 'other'), transport()).e;
  await colleague.refreshCounts();
  expect(colleague.snapshot().lastSyncedAt).toBeNull();
});

function mutation(overrides: Partial<MutationInput> = {}): MutationInput {
  const id = uuidv7();
  return { id, resourceId: id, method: 'POST', path: '/v1/jobs', body: { id }, ...overrides };
}

type FakeTransport = SyncTransport & { batches: WireMutation[][]; puts: string[] };

function transport(answer: (m: WireMutation) => SyncResult | Error = (m) => ({ id: m.id, status: 201, body: m.body })): FakeTransport {
  const batches: WireMutation[][] = [];
  const puts: string[] = [];
  let slots = 0;
  return {
    batches,
    puts,
    async createUpload() {
      slots++;
      return { key: `t/1/uploads/${slots}.jpg`, put_url: `https://storage.test/${slots}`, required_headers: {}, expires_at: '' } satisfies UploadSlot;
    },
    async put(attachment) {
      puts.push(attachment.local_uri);
    },
    async sync(mutations) {
      batches.push(mutations);
      const results: SyncResult[] = [];
      for (const m of mutations) {
        const r = answer(m);
        if (r instanceof Error) {
          throw r;
        }
        results.push(r);
      }
      return results;
    },
  };
}

function engine(outbox: Outbox, t: SyncTransport, online = { value: true }, now = Date.now) {
  const timers: { delay: number; task: () => void }[] = [];
  const released: string[] = [];
  const applied: string[] = [];
  const rejected: string[] = [];
  const e = new SyncEngine({
    outbox,
    transport: t,
    isOnline: () => online.value,
    now,
    random: () => 0.5,
    schedule: (task, delay) => {
      const entry = { delay, task };
      timers.push(entry);
      return () => timers.splice(timers.indexOf(entry), 1);
    },
    onFilesReleased: (uris) => released.push(...uris),
    onApplied: (row) => applied.push(row.id),
    onRejected: (row) => rejected.push(row.id),
  });
  return { e, timers, released, applied, rejected };
}

describe('migrations', () => {
  it('builds the schema once and records the version', async () => {
    const db = nodeDatabase();
    expect(await migrate(db)).toBe(migrations.length);
    expect(await migrate(db)).toBe(migrations.length);
    const tables = await db.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name", []);
    expect(tables.map((t) => t.name)).toEqual(
      expect.arrayContaining(['outbox_mutations', 'local_attachments', 'cached_jobs', 'cached_sessions', 'cached_pages', 'sync_meta']),
    );
  });
});

describe('Outbox', () => {
  it('remembers an interrupted send after restart and leaves untried changes alone', async () => {
    const { outbox } = await setup();
    const active = mutation();
    const waiting = mutation();
    await outbox.enqueue(active);
    await outbox.enqueue(waiting);
    await outbox.markSyncing([active.id]);
    await outbox.recover();
    await outbox.recover();
    expect(await outbox.pending(2)).toMatchObject([
      { id: active.id, status: 'pending', attempts: 1 },
      { id: waiting.id, status: 'pending', attempts: 0 },
    ]);
  });

  it('replaces a local placeholder with the uploaded key in one transaction', async () => {
    const { outbox } = await setup();
    const m = mutation({
      path: '/v1/sessions/s1/events',
      body: { id: 'e1', kind: 'photo', payload: { v: 1, key: 'local://a', caption: 'local://a is mentioned' } },
      attachments: [{ localRef: 'local://a', kind: 'photo', contentType: 'image/jpeg', localUri: 'file:///pending/a.jpg', bytes: 10 }],
    });
    await outbox.enqueue(m);
    const [attachment] = await outbox.attachments([m.id]);
    await outbox.markUploaded(attachment!, 't/1/uploads/a.jpg');
    const [row] = await outbox.rows([m.id]);
    expect(JSON.parse(row!.body_json).payload).toEqual({ v: 1, key: 't/1/uploads/a.jpg', caption: 'local://a is mentioned' });
  });

  it('deletes attachments with their mutation', async () => {
    const { outbox } = await setup();
    const m = mutation({ attachments: [{ localRef: 'local://b', kind: 'audio', contentType: 'audio/mp4', localUri: 'file:///b.m4a', bytes: 5 }] });
    await outbox.enqueue(m);
    expect(await outbox.complete(m.id)).toEqual(['file:///b.m4a']);
    expect(await outbox.attachments([m.id])).toEqual([]);
  });

  it('holds dependent repairs until their own prerequisite is resolved, even across retries', async () => {
    const { outbox } = await setup();
    const inputs = ['site', 'asset', 'job', 'repair'].map(id => mutation({ id, resourceId: 'one' }));
    for (const input of inputs) await outbox.enqueue(input);
    await outbox.needsAttention('site', 422, null, 'site');
    await outbox.needsAttention('asset', 424, null, 'waiting');
    await outbox.needsAttention('job', 409, null, 'job');
    await outbox.needsAttention('repair', 424, null, 'waiting');
    await outbox.retry('repair');
    expect(await outbox.pending(25)).toHaveLength(0);
    await outbox.retry('site');
    expect((await outbox.pending(25)).map(r => r.id)).toEqual(['site', 'asset']);
    await outbox.discard('job');
    await outbox.retry('repair');
    expect((await outbox.pending(25)).map(r => r.id)).toEqual(['site', 'asset', 'repair']);
  });

  it('ignores stale retry and discard actions after a change has started sending', async () => {
    const { outbox } = await setup();
    const input = mutation({ attachments: [{ localRef: 'local://image', kind: 'photo', contentType: 'image/jpeg', localUri: 'file:///image.jpg', bytes: 10 }] });
    await outbox.enqueue(input);
    await outbox.needsAttention(input.id, 422, null, 'retry');
    await outbox.retry(input.id);
    await outbox.markSyncing([input.id]);
    await outbox.retry(input.id);
    expect((await outbox.get(input.id))?.status).toBe('syncing');
    expect(await outbox.discard(input.id)).toBeNull();
    expect((await outbox.get(input.id))?.status).toBe('syncing');
    expect(await outbox.attachments([input.id])).toHaveLength(1);
  });

  it('requeues later dependency failures with a retried mutation', async () => {
    const { outbox } = await setup();
    const first = mutation();
    const dependent = mutation({ resourceId: first.resourceId });
    const unrelated = mutation();
    for (const m of [first, dependent, unrelated]) {
      await outbox.enqueue(m);
    }
    await outbox.needsAttention(first.id, 422, { code: 'validation' }, 'bad');
    await outbox.needsAttention(dependent.id, 424, { code: 'dependency_failed' }, 'dep');
    await outbox.needsAttention(unrelated.id, 424, { code: 'dependency_failed' }, 'other');
    await outbox.retry(first.id);
    const statuses = Object.fromEntries((await outbox.all()).map((r) => [r.id, r.status]));
    expect(statuses).toEqual({ [first.id]: 'pending', [dependent.id]: 'pending', [unrelated.id]: 'needs_attention' });
  });
});

describe('SyncEngine', () => {
  it('refreshes committed changes when a later receipt fails, then recovers the rest', async () => {
    const { outbox } = await setup();
    const first = mutation();
    const second = mutation();
    await outbox.enqueue(first);
    await outbox.enqueue(second);
    const committed: string[] = [];
    const refreshes: string[][] = [];
    let broken = true;
    const engine = new SyncEngine({
      outbox, transport: transport(), isOnline: () => true,
      schedule: () => () => undefined,
      saveResult: async (_, row) => {
        if (broken && row.id === second.id) throw new Error('Storage unavailable');
        return () => committed.push(row.id);
      },
      onBatchEnd: () => refreshes.push(committed.splice(0)),
    });
    await engine.trigger('start');
    expect(refreshes).toEqual([[first.id]]);
    expect((await outbox.status()).pending).toBe(1);
    broken = false;
    await engine.trigger('manual');
    expect(refreshes).toEqual([[first.id], [second.id]]);
    expect((await outbox.status()).pending).toBe(0);
  });

  it.each(['slot', 'upload', 'replay'] as const)('leaves a stalled %s on the old network and retries the same work', async phase => {
    const { outbox } = await setup();
    const t = transport();
    const online = { value: true };
    const { e, timers, applied, released } = engine(outbox, t, online);
    const item = mutation({
      path: '/v1/assets',
      body: { nameplate_photo_key: 'local://p' },
      attachments: [{ localRef: 'local://p', kind: 'photo', contentType: 'image/jpeg', localUri: 'file:///p.jpg', bytes: 9 }],
    });
    await outbox.enqueue(item);
    const started = Promise.withResolvers<AbortSignal>();
    const stall = (signal: AbortSignal) => new Promise<never>((_, reject) => {
      started.resolve(signal);
      signal?.addEventListener('abort', () => reject(new Error('Aborted')));
    });
    const { createUpload, put, sync } = t;
    const sent: WireMutation[][] = [];
    if (phase === 'slot') t.createUpload = (_, signal) => stall(signal);
    if (phase === 'upload') t.put = (_, __, signal) => stall(signal);
    if (phase === 'replay') t.sync = (batch, signal) => {
      sent.push(batch);
      return stall(signal);
    };
    const sending = e.trigger('start');
    const old = await started.promise;
    expect(old).toBeDefined();
    online.value = false;
    e.connectionLost();
    expect(old.aborted).toBe(true);
    expect(released).toEqual([]);
    Object.assign(t, { createUpload, put, sync });
    // The new network can come up before cancellation finishes unwinding.
    online.value = true;
    await Promise.all([sending, e.trigger('online')]);
    expect(timers).toEqual([]);
    expect(applied).toEqual([item.id]);
    expect(t.puts).toHaveLength(1);
    expect(released).toEqual(['file:///p.jpg']);
    if (phase === 'replay') expect(t.batches).toEqual(sent);
    expect(e.snapshot()).toMatchObject({ phase: 'idle', pending: 0, needsAttention: 0 });
  });

  it('sends a save whose local transaction finished after a brief disconnect', async () => {
    const { outbox } = await setup();
    const t = transport();
    const online = { value: true };
    const { e, applied } = engine(outbox, t, online);
    const item = mutation();
    const commit = Promise.withResolvers<void>();
    const enqueue = outbox.enqueue.bind(outbox);
    jest.spyOn(outbox, 'enqueue').mockImplementationOnce(async input => {
      await commit.promise;
      return enqueue(input);
    });
    const saving = e.submit(item);
    online.value = false;
    e.connectionLost();
    online.value = true;
    await e.trigger('online');
    commit.resolve();
    await expect(saving).resolves.toMatchObject({ state: 'applied' });
    expect(applied).toEqual([item.id]);
  });

  it.each([201, 401, 429])('honors a late %s while switching networks', async status => {
    const { outbox } = await setup();
    const t = transport();
    const online = { value: true };
    const { e, timers, applied } = engine(outbox, t, online, () => 3000);
    const item = mutation();
    await outbox.enqueue(item);
    const reply = Promise.withResolvers<SyncResult[]>();
    const started = Promise.withResolvers<void>();
    t.sync = jest.fn(async () => { started.resolve(); return reply.promise; });
    const sending = e.trigger('start');
    await started.promise;
    online.value = false;
    e.connectionLost();
    online.value = true;
    const retry = e.trigger('online');
    if (status === 201) reply.resolve([{ id: item.id, status, body: item.body }]);
    else reply.reject(new ApiError(status, null, 8));
    await Promise.all([sending, retry]);
    expect(t.sync).toHaveBeenCalledTimes(1);
    expect(applied).toEqual(status === 201 ? [item.id] : []);
    expect(timers.map(timer => timer.delay)).toEqual(status === 429 ? [8000] : []);
    if (status === 401) expect(e.snapshot().phase).toBe('blocked');
    if (status === 429) expect(e.snapshot().retryAllowedAt).toBe(11000);
  });

  it('cannot send an old queue after leaving the account during an upload', async () => {
    const { outbox } = await setup();
    const t = transport();
    const { e } = engine(outbox, t);
    const item = mutation({ attachments: [{ localRef: 'local://a', kind: 'audio', contentType: 'audio/mp4', localUri: 'file:///a', bytes: 1 }] });
    await outbox.enqueue(item);
    const upload = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    t.put = async () => { started.resolve(); await upload.promise; };
    const sending = e.trigger('start');
    await started.promise;
    e.pause();
    upload.resolve();
    await sending;
    await e.trigger('foreground');
    expect(t.batches).toHaveLength(0);
    expect((await outbox.get(item.id))?.status).toBe('pending');
    e.unblock();
    await e.trigger('start');
    expect(t.batches).toHaveLength(1);
  });

  it('resumes every interrupted receipt when a temporary update block lifts without a restart', async () => {
    const { outbox } = await setup();
    const first = mutation();
    const second = mutation();
    await outbox.enqueue(first);
    await outbox.enqueue(second);
    const t = transport();
    const { e, applied } = engine(outbox, t);
    const send = t.sync;
    const reply = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    t.sync = async (rows, signal) => {
      const results = await send(rows, signal);
      started.resolve();
      await reply.promise;
      return results;
    };
    const sending = e.trigger('start');
    await started.promise;
    e.pause();
    reply.resolve();
    await sending;
    expect(applied).toEqual([]);
    await e.trigger('foreground');
    expect(t.batches).toHaveLength(1);
    e.unblock();
    await e.trigger('start');
    expect(await outbox.all()).toEqual([]);
    expect(e.snapshot()).toMatchObject({ phase: 'idle', pending: 0 });
    expect(t.batches.map(batch => batch.map(row => row.id))).toEqual([[first.id, second.id], [first.id, second.id]]);
    expect(applied).toEqual([first.id, second.id]);
  });

  it('retries only unfinished changes after the first receipt commits before a pause', async () => {
    const { outbox } = await setup();
    const first = mutation(), second = mutation(), third = mutation();
    for (const row of [first, second, third]) await outbox.enqueue(row);
    const t = transport();
    const e = new SyncEngine({
      outbox, transport: t, isOnline: () => true,
      onApplied: row => { if (row.id === first.id) e.pause(); },
    });
    await e.trigger('start');
    expect((await outbox.all()).map(row => row.id)).toEqual([second.id, third.id]);
    e.unblock();
    await e.trigger('start');
    expect(t.batches[1]?.map(row => row.id)).toEqual([second.id, third.id]);
    expect(await outbox.all()).toEqual([]);
  });

  it('confirms evidence on the phone before a slow reply, then routes refusal to review', async () => {
    const { outbox } = await setup();
    const t = transport();
    const { e, rejected } = engine(outbox, t);
    const note = mutation({ path: '/v1/sessions/s/events', body: { kind: 'note', payload: { text: 'No access' } } });
    const gate = Promise.withResolvers<SyncResult[]>();
    const started = Promise.withResolvers<void>();
    t.sync = () => { started.resolve(); return gate.promise; };
    const saved = e.submit(note, 'local');
    await started.promise;
    const result = await Promise.race([saved, Promise.resolve('still waiting')]);
    const row = await outbox.get(note.id);
    gate.resolve([{ id: note.id, status: 403, problem: { code: 'forbidden' } }]);
    await e.trigger('enqueue');
    expect(result).toEqual({ state: 'queued', reason: 'sending' });
    expect(row?.status).toBe('syncing');
    expect(rejected).toEqual([note.id]);
    expect((await outbox.get(note.id))?.status).toBe('needs_attention');
  });

  it('continues sending a decision after the form stops waiting, without a duplicate attempt', async () => {
    const { outbox } = await setup();
    const t = transport();
    const { e, timers, applied } = engine(outbox, t);
    const decision = mutation({ path: '/v1/sessions/s/conclusion', body: { decision: 'accept', card_seq: 4 } });
    const gate = Promise.withResolvers<SyncResult[]>();
    const started = Promise.withResolvers<void>();
    t.sync = jest.fn(async () => { started.resolve(); return gate.promise; });
    const saving = e.submit(decision, { replyWithinMs: 1500 });
    await started.promise;
    const timer = timers[0]!;
    timer.task();
    const result = await saving;
    const pending = await outbox.get(decision.id);
    gate.resolve([{ id: decision.id, status: 200, body: {} }]);
    await e.trigger('enqueue');
    expect(timer.delay).toBe(1500);
    expect(result).toEqual({ state: 'queued', reason: 'sending' });
    expect(pending?.status).toBe('syncing');
    expect(t.sync).toHaveBeenCalledTimes(1);
    expect(applied).toEqual([decision.id]);
    expect(await outbox.all()).toEqual([]);
  });

  it('uses a timely decision reply and cancels the form timer', async () => {
    const { outbox } = await setup();
    const { e, timers } = engine(outbox, transport());
    const item = mutation({ path: '/v1/sessions/s/conclusion' });
    await expect(e.submit(item, { replyWithinMs: 1500 })).resolves.toMatchObject({ state: 'applied' });
    expect(timers).toEqual([]);
  });

  it('reports a failed local save before attempting to deliver evidence', async () => {
    const { outbox } = await setup();
    const t = transport();
    const { e } = engine(outbox, t);
    jest.spyOn(outbox, 'enqueue').mockRejectedValueOnce(new Error('No space'));
    await expect(e.submit(mutation(), 'local')).rejects.toThrow('No space');
    expect(t.batches).toHaveLength(0);
  });

  it('sends a saved mutation and resolves with the server answer', async () => {
    const { outbox } = await setup();
    const t = transport();
    const { e, applied } = engine(outbox, t);
    const idle = Promise.withResolvers<void>();
    const unsubscribe = e.subscribe(snapshot => {
      if (applied.length && snapshot.phase === 'idle') idle.resolve();
    });
    const m = mutation();
    await expect(e.submit(m)).resolves.toEqual({ state: 'applied', status: 201, body: { id: m.id } });
    expect(applied).toEqual([m.id]);
    // The per-item answer may precede the end of reconciliation.
    await idle.promise;
    unsubscribe();
    expect(await outbox.status()).toEqual({ pending: 0, needsAttention: 0, lastSyncedAt: expect.any(Number) });
    expect(e.snapshot().phase).toBe('idle');
  });

  it('keeps mutations queued while offline and sends them once back online', async () => {
    const { outbox } = await setup();
    const online = { value: false };
    const t = transport();
    const { e } = engine(outbox, t, online);
    await expect(e.submit(mutation())).resolves.toEqual({ state: 'queued', reason: 'offline' });
    expect(t.batches).toHaveLength(0);
    online.value = true;
    await e.trigger('online');
    expect(t.batches).toHaveLength(1);
    expect(await outbox.status()).toEqual({ pending: 0, needsAttention: 0, lastSyncedAt: expect.any(Number) });
  });

  it.each([429, 503])('waits out the server delay after %s across foreground, reconnect and retry', async status => {
    const { outbox } = await setup();
    let now = 10_000;
    let limited = true;
    const online = { value: true };
    const t = transport(m => limited ? new ApiError(status, null, 8) : { id: m.id, status: 201, body: m.body });
    const { e, timers } = engine(outbox, t, online, () => now);
    const first = mutation(), second = mutation();
    await outbox.enqueue(first);
    await e.trigger('start');
    expect(timers.map(timer => timer.delay)).toEqual([8_000]);
    limited = false;
    now += 700;
    await e.trigger('foreground');
    await e.trigger('manual');
    online.value = false;
    await expect(e.submit(second)).resolves.toEqual({ state: 'queued', reason: 'offline' });
    online.value = true;
    now = 17_999;
    await e.trigger('online');
    expect(t.batches).toHaveLength(1);
    expect(e.snapshot()).toMatchObject({ pending: 2, phase: 'backoff', nextAttemptAt: 18_000 });
    expect(timers).toHaveLength(1);
    now++;
    timers.shift()!.task();
    await e.trigger('foreground');
    expect(t.batches.map(batch => batch.map(row => row.id))).toEqual([[first.id], [first.id, second.id]]);
    expect(e.snapshot()).toMatchObject({ pending: 0, phase: 'idle' });
  });

  it('uploads attachments before replaying the mutation that references them', async () => {
    const { outbox } = await setup();
    const t = transport();
    const { e, released } = engine(outbox, t);
    const m = mutation({
      path: '/v1/assets',
      body: { id: 'a1', nameplate_photo_key: 'local://p' },
      attachments: [{ localRef: 'local://p', kind: 'photo', contentType: 'image/jpeg', localUri: 'file:///p.jpg', bytes: 9 }],
    });
    await e.submit(m);
    expect(t.puts).toEqual(['file:///p.jpg']);
    expect(t.batches[0]![0]!.body).toEqual({ id: 'a1', nameplate_photo_key: 't/1/uploads/1.jpg' });
    expect(released).toEqual(['file:///p.jpg']);
  });

  it.each(['photo', 'audio'] as const)('recovers an expired %s after restart and reuses the replacement after a lost reply', async kind => {
    const { db, outbox } = await setup();
    const payload = { v: 1, key: 'local://file', caption: 't/1/uploads/1.jpg' };
    const m = mutation({
      path: '/v1/sessions/s1/events', resourceId: 's1', body: { id: 'event', kind, payload },
      attachments: [{ localRef: payload.key, kind, contentType: kind === 'audio' ? 'audio/mp4' : 'image/jpeg',
        localUri: 'file:///pending/visit', bytes: 10 }],
    });
    let attempt = 0;
    const t = transport(row => {
      if (++attempt === 1) return { id: row.id, status: 404, problem: { code: 'upload_not_found' } };
      if (attempt === 2) return new NetworkError('reply lost');
      return { id: row.id, status: 201 };
    });
    await outbox.enqueue(m);
    const first = engine(outbox, t);
    await first.e.trigger('online');
    expect(await outbox.get(m.id)).toMatchObject({ status: 'needs_attention', last_status_code: 404 });
    expect(first.released).toEqual([]);
    const restored = new Outbox(new LocalStore(db), 'tech');
    const { e, released } = engine(restored, t);
    await e.trigger('start');
    expect(await new Outbox(new LocalStore(db), 'other').retry(m.id)).toBe(false);
    expect(t.puts).toEqual(['file:///pending/visit']);
    expect(await restored.retry(m.id)).toBe(true);
    await e.trigger('manual');
    expect(released).toEqual([]);
    expect(t.puts).toEqual(['file:///pending/visit', 'file:///pending/visit']);
    expect(t.batches[1]).toEqual([{ ...t.batches[0]![0],
      body: { id: 'event', kind, payload: { ...payload, key: 't/1/uploads/2.jpg' } } }]);
    await e.trigger('manual');
    expect(t.batches[2]).toEqual(t.batches[1]);
    expect(t.puts).toHaveLength(2);
    expect(released).toEqual(['file:///pending/visit']);
    expect(await restored.all()).toEqual([]);
  });

  it('does not resend a file on a failure of the whole batch, even with a misleading error code', async () => {
    const { outbox } = await setup();
    const m = mutation({
      path: '/v1/assets', body: { id: 'a1', nameplate_photo_key: 'local://p' },
      attachments: [{ localRef: 'local://p', kind: 'photo', contentType: 'image/jpeg', localUri: 'file:///p.jpg', bytes: 9 }],
    });
    const t = transport(() => new ApiError(404, { code: 'upload_not_found' }));
    const { e } = engine(outbox, t);
    await e.submit(m);
    expect((await outbox.get(m.id))?.last_error).toMatch(/^not_found:/);
    expect(await outbox.retry(m.id)).toBe(true);
    await e.trigger('manual');
    expect(t.puts).toHaveLength(1);
    expect(t.batches[1]).toEqual(t.batches[0]);
  });

  it('keeps an unrelated file out of a refused nameplate, even on the same mutation', async () => {
    const { outbox } = await setup();
    const m = mutation({
      path: '/v1/assets', body: { id: 'a1', nameplate_photo_key: 'expired' },
      attachments: [{ localRef: 'local://p', kind: 'photo', contentType: 'image/jpeg', localUri: 'file:///p.jpg', bytes: 9, uploadedKey: 'other' }],
    });
    const t = transport(row => ({ id: row.id, status: 404, problem: { code: 'upload_not_found' } }));
    await engine(outbox, t).e.submit(m);
    expect((await outbox.get(m.id))?.last_status_code).toBe(410);
    expect(await outbox.attachments([m.id])).toMatchObject([{ uploaded_key: 'other' }]);
    expect(t.puts).toEqual([]);
  });

  it.each([[404, 'not_found'], [403, 'forbidden'], [422, 'upload_not_found']] as const)(
    'keeps a completed upload after an unrelated %i refusal', async (status, code) => {
      const { outbox } = await setup();
      const unit = mutation({
        path: '/v1/assets', body: { id: 'a1', nameplate_photo_key: 'local://p' },
        attachments: [{ localRef: 'local://p', kind: 'photo', contentType: 'image/jpeg', localUri: 'file:///p.jpg', bytes: 9 }],
      });
      const t = transport(row => ({ id: row.id, status, problem: { code } }));
      const { e } = engine(outbox, t);
      await e.submit(unit);
      await outbox.retry(unit.id);
      await e.trigger('manual');
      expect(t.puts).toHaveLength(1);
      expect(t.batches[1]).toEqual(t.batches[0]);
    },
  );

  it.each(['photo', 'audio'] as const)('keeps %s available when storage cannot be reached', async kind => {
    const { outbox } = await setup();
    const t = transport();
    jest.spyOn(t, 'put').mockRejectedValueOnce(new NetworkError('private storage URL'));
    const { e, released } = engine(outbox, t);
    const m = mutation({
      body: { key: 'local://media' },
      attachments: [{ localRef: 'local://media', kind, contentType: kind === 'photo' ? 'image/jpeg' : 'audio/mp4',
        localUri: 'file:///media', bytes: 9 }],
    });
    await expect(e.submit(m)).resolves.toEqual({ state: 'queued', reason: 'retrying' });
    expect(e.snapshot().lastError).toBe(kind === 'photo'
      ? 'Photo upload interrupted. The photo is saved on this phone.'
      : 'Recording upload interrupted. The recording is saved on this phone.');
    expect(released).toEqual([]);
    expect(t.batches).toEqual([]);
    await e.trigger('manual');
    expect(t.batches[0]?.[0]).toMatchObject({ id: m.id, body: { key: 't/1/uploads/2.jpg' } });
    expect(released).toEqual(['file:///media']);
    expect(e.snapshot()).toMatchObject({ phase: 'idle', pending: 0, lastError: null });
  });

  it('sends new work during a transcription outage without retrying the recording early', async () => {
    const { outbox } = await setup();
    const path = '/v1/sessions/session/events';
    const voice = mutation({ path, body: { kind: 'audio', payload: { key: 'stored' } } });
    let now = 10_000;
    let ready = false;
    const t = transport(m => m.id === voice.id && !ready
      ? { id: m.id, status: 503, problem: { code: 'degraded', degraded_features: ['typed_input'] } }
      : { id: m.id, status: 200, body: m.body });
    const { e, timers, applied } = engine(outbox, t, { value: true }, () => now);
    await outbox.enqueue(voice);
    await e.trigger('online');
    now += 300;
    const reading = mutation({ path, resourceId: voice.resourceId, body: { kind: 'reading', payload: { for_card_seq: 2 } } });
    await expect(e.submit(reading)).resolves.toMatchObject({ state: 'applied' });
    await e.trigger('enqueue');
    expect(t.batches.map(batch => batch.map(row => row.id))).toEqual([[voice.id], [reading.id]]);
    expect(e.snapshot()).toMatchObject({ pending: 1, phase: 'backoff', nextAttemptAt: 11_000 });
    expect(timers.map(timer => timer.delay)).toEqual([700]);
    ready = true;
    now += 700;
    timers.shift()!.task();
    await e.trigger('enqueue');
    expect(applied).toEqual([reading.id, voice.id]);
    expect(e.snapshot()).toMatchObject({ pending: 0, phase: 'idle' });
  });

  it('keeps draining an offline queue even when the first 25 recordings are awaiting speech', async () => {
    const { outbox } = await setup();
    const path = '/v1/sessions/session/events';
    for (let i = 0; i < 25; i++) {
      await outbox.enqueue(mutation({ path, body: { kind: 'audio', payload: { key: 'clip-' + i } } }));
    }
    const job = mutation();
    await outbox.enqueue(job);
    const t = transport(m => m.id === job.id
      ? { id: m.id, status: 201, body: m.body }
      : { id: m.id, status: 503, problem: { code: 'degraded', degraded_features: ['typed_input'] } });
    const { e, timers, applied } = engine(outbox, t);
    await e.trigger('online');
    expect(applied).toEqual([job.id]);
    expect(t.batches.map(batch => batch.length)).toEqual([25, 1]);
    expect(timers).toHaveLength(1);
    expect(e.snapshot()).toMatchObject({ pending: 25, phase: 'backoff' });
  });

  it.each([429, 503])('does not treat a general %s as permission to skip a failed audio write', async status => {
    const { outbox } = await setup();
    const path = '/v1/sessions/session/events';
    await outbox.enqueue(mutation({ path, body: { kind: 'audio', payload: { key: 'stored' } } }));
    const t = transport(m => ({ id: m.id, status, problem: { code: 'degraded' } }));
    const { e } = engine(outbox, t);
    await e.trigger('online');
    await expect(e.submit(mutation())).resolves.toEqual({ state: 'queued', reason: 'retrying' });
    expect(t.batches).toHaveLength(1);
  });

  it('confirms later notes while speech is unavailable and retries the same audio without a second upload', async () => {
    const { outbox } = await setup();
    const voice = mutation({
      path: '/v1/sessions/session/events',
      body: { kind: 'audio', payload: { key: 'local://voice' } },
      attachments: [{ localRef: 'local://voice', kind: 'audio', contentType: 'audio/mp4', localUri: 'file:///clip', bytes: 9 }],
    });
    const note = mutation({ path: voice.path, resourceId: voice.resourceId, body: { kind: 'note', payload: { text: 'Outside' } } });
    let closed = false;
    const t = transport(m => {
      if (m.id === note.id) return { id: m.id, status: 201 };
      if (!closed) return { id: m.id, status: 503, problem: { code: 'degraded', degraded_features: ['typed_input'] } };
      return { id: m.id, status: 200, body: { transcript_status: 'unavailable' } };
    });
    const { e, released, applied } = engine(outbox, t);
    await outbox.enqueue(voice);
    await outbox.enqueue(note);
    await e.trigger('online');
    expect(e.snapshot()).toMatchObject({ pending: 1, phase: 'backoff', lastError: 'Voice transcription is unavailable. You can type instead.' });
    expect(applied).toEqual([note.id]);
    expect(released).toEqual([]);
    closed = true;
    await e.trigger('manual');
    expect(t.puts).toEqual(['file:///clip']);
    expect(t.batches[1]).toEqual([t.batches[0]![0]]);
    expect(released).toEqual(['file:///clip']);
    expect(applied).toEqual([note.id, voice.id]);
    expect(e.snapshot()).toMatchObject({ pending: 0, phase: 'idle', lastError: null });
  });

  it('holds a refused mutation for review and keeps the rest moving', async () => {
    const { outbox } = await setup();
    const bad = mutation();
    const t = transport((m) =>
      m.id === bad.id ? { id: m.id, status: 409, problem: { code: 'invalid_transition', current: { v: 2 } } } : { id: m.id, status: 201 },
    );
    const { e, rejected } = engine(outbox, t, { value: false });
    await e.submit(bad);
    await e.submit(mutation());
    (e as unknown as { deps: { isOnline: () => boolean } }).deps.isOnline = () => true;
    await e.trigger('manual');
    const rows = await outbox.all();
    expect(rows).toHaveLength(1);
    expect(rejected).toEqual([bad.id]);
    expect(rows[0]).toMatchObject({ id: bad.id, status: 'needs_attention', last_status_code: 409, server_current: '{"v":2}' });
    expect(e.snapshot().needsAttention).toBe(1);
  });

  it('backs off on server errors and retries with the same mutation ids', async () => {
    const { outbox } = await setup();
    let fail = true;
    const t = transport((m) => (fail ? new ApiError(503, { code: 'degraded' }) : { id: m.id, status: 200 }));
    const { e, timers } = engine(outbox, t);
    const m = mutation();
    await expect(e.submit(m)).resolves.toEqual({ state: 'queued', reason: 'retrying' });
    expect(e.snapshot().phase).toBe('backoff');
    const retry = timers.find((timer) => timer.delay === 1000);
    expect(retry).toBeDefined();
    expect((await outbox.all())[0]).toMatchObject({ status: 'pending', attempts: 1 });
    fail = false;
    retry!.task();
    await e.trigger('manual');
    expect(t.batches.map((b) => b.map((x) => x.id))).toEqual([[m.id], [m.id]]);
    expect(await outbox.status()).toEqual({ pending: 0, needsAttention: 0, lastSyncedAt: expect.any(Number) });
  });

  it('stops when the server refuses the client and keeps the outbox', async () => {
    const { outbox } = await setup();
    const t = transport(() => new ApiError(426, { code: 'upgrade_required' }));
    const blocked: number[] = [];
    const e = new SyncEngine({ outbox, transport: t, isOnline: () => true, schedule: () => () => undefined, onBlocked: (err) => blocked.push(err.status) });
    await e.submit(mutation());
    expect(blocked).toEqual([426]);
    expect(e.snapshot().phase).toBe('blocked');
    expect(await outbox.status()).toEqual({ pending: 1, needsAttention: 0, lastSyncedAt: null });
  });

  it('keeps observations together across an intervening job even when the next row is unrelated', async () => {
    const { outbox } = await setup();
    const t = transport();
    const { e } = engine(outbox, t);
    for (let i = 0; i < 23; i++) await outbox.enqueue(mutation());
    const path = '/v1/sessions/active/events';
    const reading = mutation({ path, body: { payload: { for_card_seq: 3 } } });
    const other = mutation();
    const photo = mutation({ path, body: { payload: { for_card_seq: 3 } } });
    const note = mutation();
    for (const m of [reading, other, note, photo]) await outbox.enqueue(m);
    await e.trigger('start');
    expect(t.batches.map(b => b.length)).toEqual([23, 4]);
    expect(t.batches[1]!.map(m => m.id)).toEqual([reading.id, other.id, note.id, photo.id]);
  });

  it.each([[409, 201], [201, 409], [201, 201], [0], [200.5], [301], [600]].map(statuses => ({ statuses })))(
    'retries only the unconfirmed change for receipt statuses $statuses',
    async ({ statuses }) => {
      const { outbox } = await setup();
      const job = mutation();
      const other = mutation();
      await outbox.enqueue(job);
      await outbox.enqueue(other);
      const t = transport();
      const sync = jest.spyOn(t, 'sync').mockResolvedValueOnce([
        ...statuses.map(status => ({ id: job.id, status })),
        { id: other.id, status: 201, body: other.body },
      ]);
      const { e, applied, rejected } = engine(outbox, t);
      await e.trigger('start');
      expect(e.snapshot()).toMatchObject({ phase: 'backoff', pending: 1, needsAttention: 0 });
      expect(applied).toEqual([other.id]);
      expect(rejected).toEqual([]);
      expect(await outbox.pending(2)).toMatchObject([{
        id: job.id, attempts: 1, last_status_code: null,
        last_error: 'No confirmation yet. Your changes are saved on this phone.',
      }]);
      await e.trigger('manual');
      expect(sync.mock.calls[1]![0]).toEqual([sync.mock.calls[0]![0][0]]);
      expect(applied).toEqual([other.id, job.id]);
      expect(e.snapshot()).toMatchObject({ phase: 'idle', pending: 0 });
    },
  );

  it('keeps a malformed batch reply retryable with the same IDs and releases settled timers', async () => {
    const { outbox } = await setup();
    let truncated = true;
    const t = transport(m => truncated ? new ContractError('/v1/sync', 'body is not JSON') : { id: m.id, status: 200 });
    const { e, timers } = engine(outbox, t);
    const job = mutation();
    await expect(e.submit(job)).resolves.toEqual({ state: 'queued', reason: 'retrying' });
    expect(await outbox.status()).toEqual({ pending: 1, needsAttention: 0, lastSyncedAt: null });
    expect(timers.map(t => t.delay)).toEqual([1000]);
    truncated = false;
    await e.trigger('manual');
    expect(t.batches.map(b => b[0]!.id)).toEqual([job.id, job.id]);
    expect(timers).toEqual([]);
  });

  it.each([201, 409])('delivers status %i to the first save when two forms use one draft ID', async status => {
    const { outbox } = await setup();
    const t = transport(row => status === 201 ? { id: row.id, status, body: row.body }
      : { id: row.id, status, problem: { code: 'conflict' } });
    const { e, timers } = engine(outbox, t);
    const job = mutation();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const send = t.sync;
    t.sync = async (rows, signal) => {
      const receipt = await send(rows, signal);
      entered.resolve();
      await release.promise;
      return receipt;
    };
    const first = e.submit(job);
    await entered.promise;
    const other = await e.submit({ ...job, body: { id: job.id, reported_fault: 'Other entry' } }, 'local')
      .catch(error => error);
    release.resolve();
    await e.trigger('foreground');
    expect(await Promise.race([first, Promise.resolve('still waiting')])).toMatchObject({
      status, state: status === 201 ? 'applied' : 'rejected',
    });
    expect(describeError(other)).toMatch(/already being saved.*check sync/i);
    expect(t.batches.flat()).toEqual([expect.objectContaining({ id: job.id, body: job.body })]);
    expect(timers).toHaveLength(0);
    const queued = await outbox.all();
    expect(queued).toHaveLength(status === 201 ? 0 : 1);
    if (queued.length) expect(queued[0]?.status).toBe('needs_attention');
  });

  it('allows the same change to be saved again after the first local write failed', async () => {
    const { outbox } = await setup();
    const { e } = engine(outbox, transport(), { value: false });
    const job = mutation();
    jest.spyOn(outbox, 'enqueue').mockRejectedValueOnce(new Error('storage full'));
    await expect(e.submit(job)).rejects.toThrow('storage full');
    await expect(e.submit(job)).resolves.toMatchObject({ state: 'queued', reason: 'offline' });
    expect(await outbox.all()).toHaveLength(1);
  });

  it('keeps the ID reserved after a fast receipt until the local save returns', async () => {
    const { outbox } = await setup();
    const t = transport();
    const { e } = engine(outbox, t);
    const job = mutation();
    const enqueue = outbox.enqueue.bind(outbox);
    jest.spyOn(outbox, 'enqueue').mockImplementationOnce(async input => {
      const files = await enqueue(input);
      await e.trigger('foreground');
      expect(await outbox.get(job.id)).toBeNull();
      await expect(e.submit(job, 'local')).rejects.toBeInstanceOf(SaveInProgressError);
      return files;
    });
    await expect(e.submit(job)).resolves.toMatchObject({ state: 'applied', status: 201 });
    expect(t.batches).toHaveLength(1);
  });

  it('does not lose a fast acknowledgement when a foreground sync starts during submit', async () => {
    const { outbox } = await setup();
    const t = transport();
    const { e, timers } = engine(outbox, t);
    const enqueue = outbox.enqueue.bind(outbox);
    jest.spyOn(outbox, 'enqueue').mockImplementation(async (input) => {
      const files = await enqueue(input);
      await e.trigger('foreground');
      return files;
    });
    const outcome = e.submit(mutation());
    await new Promise(resolve => setTimeout(resolve, 10));
    for (const timer of [...timers]) timer.task();
    await expect(outcome).resolves.toMatchObject({ state: 'applied' });
    expect(t.batches).toHaveLength(1);
    expect(timers).toEqual([]);
  });

  it('keeps one reviewable job if a foreground refusal wins the race with a local save', async () => {
    const { outbox } = await setup();
    const t = transport(m => ({ id: m.id, status: 409, problem: { code: 'conflict' } }));
    const { e } = engine(outbox, t);
    const enqueue = outbox.enqueue.bind(outbox);
    jest.spyOn(outbox, 'enqueue').mockImplementation(async input => {
      const files = await enqueue(input);
      await e.trigger('foreground');
      return files;
    });
    const job = mutation();
    await expect(e.submit(job, 'local')).resolves.toMatchObject({ state: 'rejected', status: 409 });
    expect(await outbox.all()).toEqual([expect.objectContaining({ id: job.id, status: 'needs_attention' })]);
    expect(t.batches).toHaveLength(1);
  });

  it('retries a refused dependency if its earlier change was rate limited', async () => {
    const { outbox } = await setup();
    const job = mutation();
    const change = mutation({ resourceId: job.resourceId });
    const t = transport(m => m.id === job.id
      ? { id: m.id, status: 429, problem: { code: 'rate_limited' } }
      : { id: m.id, status: 424, problem: { code: 'dependency_failed' } });
    const { e } = engine(outbox, t);
    await outbox.enqueue(job);
    await outbox.enqueue(change);
    await e.trigger('start');
    expect(await outbox.status()).toEqual({ pending: 2, needsAttention: 0, lastSyncedAt: null });
    expect(e.snapshot()).toMatchObject({ phase: 'backoff', lastError: 'Too many attempts. Wait a few minutes and try again.' });
  });

  it('recovers an interrupted reconciliation without waiting for the phone to restart', async () => {
    const { outbox } = await setup();
    const job = mutation();
    await outbox.enqueue(job);
    const t = transport();
    const { e } = engine(outbox, t);
    jest.spyOn(outbox, 'complete').mockRejectedValueOnce(new Error('database is busy'));
    await e.trigger('start');
    expect(e.snapshot().phase).toBe('backoff');
    await e.trigger('manual');
    expect(t.batches.map(batch => batch[0]!.id)).toEqual([job.id, job.id]);
    expect(await outbox.all()).toEqual([]);
    expect(e.snapshot().phase).toBe('idle');
  });

  it.each(['a dropped reply', 'timeout', 'no result', 'missing prerequisite'])(
    'retains the original changes for confirmation after %s and retries once', async failure => {
      const { outbox } = await setup();
      const first = mutation();
      const dependent = mutation({ resourceId: first.resourceId });
      const pending = failure === 'missing prerequisite' ? [first, dependent] : [first];
      for (const item of pending) await outbox.enqueue(item);
      const t = transport();
      const sync = jest.spyOn(t, 'sync');
      if (failure === 'missing prerequisite') {
        sync.mockResolvedValueOnce([{ id: dependent.id, status: 424, problem: { code: 'dependency_failed' } }]);
      } else if (failure === 'no result') sync.mockResolvedValueOnce([]);
      else sync.mockRejectedValueOnce(new NetworkError('private detail', failure === 'timeout'));
      const { e, applied } = engine(outbox, t);
      await e.trigger('start');
      const message = 'No confirmation yet. Your changes are saved on this phone.';
      expect(e.snapshot()).toMatchObject({ phase: 'backoff', lastError: message, pending: pending.length });
      expect(await outbox.pending(2)).toMatchObject(pending.map(({ id }) => ({ id, attempts: 1, last_error: message })));
      expect(applied).toEqual([]);
      await e.trigger('manual');
      expect(sync).toHaveBeenCalledTimes(2);
      expect(sync.mock.calls[1]![0]).toEqual(sync.mock.calls[0]![0]);
      expect(applied).toEqual(pending.map(item => item.id));
      expect(e.snapshot()).toMatchObject({ phase: 'idle', lastError: null, pending: 0 });
    },
  );
});

describe('batching', () => {
  const row = (seq: number, path: string, payload?: object): OutboxRow => ({
    seq,
    id: `m${seq}`,
    resource_id: 'r',
    method: 'POST',
    path,
    if_match: null,
    idempotency_key: null,
    body_json: JSON.stringify(payload ? { payload } : {}),
    status: 'pending',
    attempts: 0,
    last_status_code: null,
    last_error: null,
    server_current: null,
    created_at: '',
  });

  it('does not split observations for one card across requests', () => {
    const batch = [row(1, '/v1/jobs'), row(2, '/v1/sessions/s/events', { for_card_seq: 4 }), row(3, '/v1/sessions/s/events', { for_card_seq: 4 })];
    const next = row(4, '/v1/sessions/s/events', { for_card_seq: 4 });
    expect(trimBatch([...batch, next], batch.length).map((r) => r.seq)).toEqual([1]);
  });

  it('sends an oversized group whole when nothing precedes it', () => {
    const batch = [row(1, '/v1/sessions/s/events', { for_card_seq: 4 })];
    expect(trimBatch([...batch, row(2, '/v1/sessions/s/events', { for_card_seq: 4 })], batch.length)).toHaveLength(1);
  });

  it('computes jittered exponential backoff capped at a minute', () => {
    expect(backoffDelayMs(0, () => 0.5)).toBe(1000);
    expect(backoffDelayMs(3, () => 0)).toBe(6400);
    expect(backoffDelayMs(3, () => 1)).toBe(9600);
    expect(backoffDelayMs(10, () => 0.5)).toBe(60_000);
  });
});

it('retains the chosen unit across restarts without sending local display details to the API', async () => {
  const { db, outbox } = await setup();
  const preview = { id: 'a1', manufacturer_text: 'Aurora', model_text: 'AR-48TC', site_name: 'Maple Street Bakery' };
  const link = mutation({ path: '/v1/jobs/j', method: 'PATCH', body: { asset_id: preview.id }, unitPreview: preview });
  await outbox.enqueue(link);
  const reopened = new Outbox(new LocalStore(db), 'tech');
  expect((await reopened.get(link.id))?.unit_preview_json).toBe(JSON.stringify(preview));
  const t = transport();
  await engine(reopened, t).e.trigger('start');
  expect(t.batches[0]?.[0]?.body).toEqual({ asset_id: 'a1' });
  expect(JSON.stringify(t.batches)).not.toContain('Maple Street');
  expect(await reopened.all()).toEqual([]);
});

function assignment() {
  const site = { id: 'site', method: 'POST', path: '/v1/sites', body: { id: 'location', name: 'Depot' } } as const;
  const unit = { id: 'asset', method: 'POST', path: '/v1/assets', body: { id: 'unit', site_id: 'location' } } as const;
  const link = mutation({ method: 'PATCH', resourceId: 'job', path: '/v1/jobs/job', body: { asset_id: 'unit' } });
  return { site, unit, link };
}

it('commits the site, equipment and link in one local transaction or none at all', async () => {
  const { outbox } = await setup();
  const { site, unit, link } = assignment();
  await expect(outbox.enqueue({ ...link, before: [site, { ...unit, id: link.id }] })).rejects.toThrow();
  expect(await outbox.all()).toEqual([]);
  await outbox.enqueue({ ...link, before: [site, unit] });
  expect((await outbox.all()).map(r => [r.path, r.resource_id])).toEqual([
    ['/v1/sites', 'job'], ['/v1/assets', 'job'], ['/v1/jobs/job', 'job'],
  ]);
});

it('keeps the job, site, unit, link and manual repair together at a batch boundary', async () => {
  const { outbox } = await setup();
  const { site, unit, link } = assignment();
  for (let i = 0; i < 23; i++) await outbox.enqueue(mutation());
  await outbox.enqueue(mutation({ resourceId: 'job', path: '/v1/jobs', body: { id: 'job' } }));
  await outbox.enqueue({ ...link, before: [site, unit] });
  await outbox.enqueue(mutation({ resourceId: 'job', path: '/v1/jobs/job/close' }));
  const t = transport();
  await engine(outbox, t).e.trigger('start');
  expect(t.batches.map(b => b.length)).toEqual([23, 5]);
  expect(t.batches[1]?.map(r => r.path)).toEqual(['/v1/jobs', '/v1/sites', '/v1/assets', '/v1/jobs/job', '/v1/jobs/job/close']);
});

it('replaces only the expired nameplate key and sends the original assignment with its precondition', async () => {
  const { outbox } = await setup();
  const { unit, link } = assignment();
  const photo = { kind: 'photo' as const, localRef: 'local://plate', localUri: 'file:///plate.jpg', contentType: 'image/jpeg',
    bytes: 90, uploadedKey: 't/1/uploads/scan.jpg' };
  await outbox.enqueue({ ...link, ifMatch: '"4"', idempotencyKey: link.id, before: [{
    ...unit, body: { ...unit.body, nameplate_photo_key: photo.uploadedKey }, attachments: [photo],
  }] });
  let expired = true;
  const t = transport(row => {
    if (!expired) return { id: row.id, status: row.method === 'PATCH' ? 200 : 201 };
    return row.id === unit.id
      ? { id: row.id, status: 404, problem: { code: 'upload_not_found' } }
      : { id: row.id, status: 424, problem: { code: 'dependency_failed' } };
  });
  const { e, released } = engine(outbox, t);
  await e.trigger('online');
  expect(t.puts).toEqual([]);
  expect(await outbox.retry(link.id)).toBe(false);
  expect(await outbox.retry(unit.id)).toBe(true);
  expired = false;
  await e.trigger('manual');
  expect(t.puts).toEqual([photo.localUri]);
  expect(t.batches[1]).toEqual([{ ...t.batches[0]![0],
    body: { ...unit.body, nameplate_photo_key: 't/1/uploads/1.jpg' } }, t.batches[0]![1]]);
  expect(released).toEqual([photo.localUri]);
  expect(await outbox.all()).toEqual([]);
});

it('treats an expired scan from an older phone without a retained copy as missing evidence', async () => {
  const { outbox } = await setup();
  const { unit, link } = assignment();
  await outbox.enqueue({ ...link, before: [{ ...unit, body: { ...unit.body, nameplate_photo_key: 'old.jpg' } }] });
  const t = transport(row => row.id === unit.id
    ? { id: row.id, status: 404, problem: { code: 'upload_not_found' } }
    : { id: row.id, status: 424, problem: { code: 'dependency_failed' } });
  await engine(outbox, t).e.trigger('online');
  expect(await outbox.get(unit.id)).toMatchObject({ last_status_code: 410, last_error: expect.stringMatching(/^file_missing:/) });
  expect(await outbox.get(link.id)).toMatchObject({ last_status_code: 424, status: 'needs_attention' });
  expect(t.puts).toEqual([]);
});

it('holds an assignment and report behind a permanently failed photo but sends unrelated work', async () => {
  const { outbox } = await setup();
  const { unit, link } = assignment();
  const photo = { kind: 'photo' as const, localRef: 'local://lost', localUri: 'file:///lost', contentType: 'image/jpeg', bytes: 10 };
  await outbox.enqueue({ ...unit, resourceId: 'job', attachments: [photo] });
  await outbox.enqueue(link);
  await outbox.enqueue(mutation({ resourceId: 'job', path: '/v1/jobs/job/close' }));
  const other = mutation();
  await outbox.enqueue(other);
  const t = transport();
  t.put = async () => { throw new ApiError(410, { code: 'file_missing' }); };
  await engine(outbox, t).e.trigger('start');
  expect(t.batches.flat().map(r => r.id)).toEqual([other.id]);
  expect((await outbox.all()).map(row => row.last_status_code)).toEqual([410, 424, 424]);
});

it('prevents foreground sync from reading a change that the transaction later rolls back', async () => {
  const { db, outbox } = await setup();
  const run = db.runAsync.bind(db);
  let observed: Promise<OutboxRow[]> | undefined;
  jest.spyOn(db, 'runAsync').mockImplementationOnce(async (sql, params) => {
    await run(sql, params);
    observed = outbox.pending(25);
    throw new Error('storage is full');
  });
  await expect(outbox.enqueue(mutation())).rejects.toThrow('storage is full');
  await expect(observed).resolves.toEqual([]);
});

it('does not tell the form to submit twice when only refreshing the count failed', async () => {
  const { outbox } = await setup();
  const t = transport();
  const { e } = engine(outbox, t);
  jest.spyOn(outbox, 'status').mockRejectedValueOnce(new Error('busy'));
  await expect(e.submit(mutation())).resolves.toMatchObject({ state: 'applied' });
  expect(t.batches.flat()).toHaveLength(1);
  expect(await outbox.all()).toEqual([]);
});

it('protects a committed offline change when the queue count cannot be read and recovers without submitting twice', async () => {
  const { outbox } = await setup();
  const online = { value: false };
  const t = transport();
  const { e } = engine(outbox, t, online);
  const input = mutation();
  jest.spyOn(outbox, 'status').mockRejectedValueOnce(new Error('busy'));
  await expect(e.submit(input)).resolves.toMatchObject({ state: 'queued', reason: 'offline' });
  expect(e.snapshot()).toMatchObject({ countsFailed: true, phase: 'offline' });
  expect((await outbox.all()).map(row => row.id)).toEqual([input.id]);
  await e.refreshCounts();
  expect(e.snapshot()).toMatchObject({ countsFailed: false, pending: 1 });
  online.value = true;
  await e.trigger('online');
  expect(t.batches.flat().map(row => row.id)).toEqual([input.id]);
  expect(e.snapshot()).toMatchObject({ phase: 'idle', pending: 0, countsFailed: false });
});

it('keeps the last read failure visible without retrying an already applied batch', async () => {
  const { outbox } = await setup();
  const t = transport();
  const { e, timers } = engine(outbox, t);
  const input = mutation();
  await outbox.enqueue(input);
  await e.refreshCounts();
  const status = jest.spyOn(outbox, 'status').mockRejectedValue(new Error('busy'));
  await e.trigger('manual');
  expect(t.batches.flat().map(row => row.id)).toEqual([input.id]);
  expect(await outbox.all()).toHaveLength(0);
  expect(timers).toHaveLength(0);
  expect(e.snapshot()).toMatchObject({ phase: 'idle', countsFailed: true });
  status.mockRestore();
  await e.refreshCounts();
  expect(e.snapshot()).toMatchObject({ countsFailed: false, pending: 0 });
  expect(e.snapshot().lastSyncedAt).not.toBeNull();
});
