import type { Asset, FixRecordInput, JobDetail } from '@/api/schemas';
import { emptyFix, toFixInput } from '@/features/fix/fixForm';
import { jobRepairContext, readRepairDraft, writeRepairDraft } from '@/features/fix/repairDraftStore';

import { Cache } from './cache';
import { cacheOwnerKey, prepare } from './database';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox, type Submission } from './outbox';
import { reviewUnit } from './replaceUnit';
import { SyncEngine } from './sync';

const mockExists = jest.fn();
jest.mock('./files', () => ({ fileExists: (uri: string) => mockExists(uri) }));

const job: JobDetail = {
  id: 'visit', version: 3, assigned_to: 'tech', status: 'open', opened_at: '2026-12-12T08:30:00Z',
};
const unit: Asset = {
  id: 'existing', site_id: 'west', site_name: 'West Clinic', serial: 'Ac23',
  manufacturer_text: 'Aurora', model_text: 'AC20', refrigerant: 'R-410A', version: 4, has_manuals: false,
};
const report: FixRecordInput = {
  service_result: 'restored',
  id: 'saved', symptom: 'Rattling', root_cause: 'Split mount', action: 'Changed mount', notes: 'Verification: No vibration\nChecked cover',
  accepted_brain_conclusion: false, fault_codes: ['E6'], parts_used: [{ part_number: 'M_123', description: 'Mount', quantity: 2 }],
  refrigerant: [{ refrigerant: 'R-410A', recovered_lb: 0, charged_lb: 0.25 }],
};
const context = jobRepairContext(job, unit.id);
const replacement: Submission = {
  id: 'approve', idempotencyKey: 'approve', method: 'PATCH', path: '/v1/jobs/visit', ifMatch: '"3"',
  resourceId: job.id, body: { asset_id: unit.id }, unitPreview: unit,
  replaceUnit: { creation: 'setup', link: 'select', report: 'close' },
};
const photo = { localRef: 'local://label', kind: 'photo' as const, contentType: 'image/jpeg', localUri: 'file:///label.jpg', bytes: 80 };

async function conflict(withReport = true) {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta(cacheOwnerKey, 'tech');
  await cache.put('cached_jobs', job.id, job);
  await cache.put('cached_assets', unit.id, { ...unit, history: [] });
  const outbox = new Outbox(store, 'tech');
  await outbox.enqueue({
    id: 'select', resourceId: job.id, method: 'PATCH', path: replacement.path, ifMatch: '"3"',
    idempotencyKey: 'select', body: { asset_id: 'typed' },
    before: [{
      method: 'POST', path: '/v1/assets', id: 'setup', attachments: [photo],
      body: { id: 'typed', site_id: 'office', manufacturer_text: 'AURORA', model_text: 'AC24', serial: 'Ac23',
        nameplate_photo_key: photo.localRef },
    }],
  });
  if (withReport) await outbox.enqueue({
    id: 'close', resourceId: job.id, method: 'POST', path: '/v1/jobs/visit/close',
    body: { expected_asset_id: 'typed', expected_fix_count: 0, fix_record: report },
  });
  await outbox.needsAttention('setup', 409, { code: 'conflict', current: unit }, 'Already on file.', true);
  const release = jest.fn();
  const restored = jest.fn();
  const sync = jest.fn(async () => [{ id: replacement.id, status: 412, problem: { code: 'version_mismatch' } }]);
  const online = { value: false };
  const engine = new SyncEngine({
    outbox, isOnline: () => online.value, schedule: () => () => undefined, onFilesReleased: release, onDraftRestored: restored,
    transport: { createUpload: jest.fn(), put: jest.fn(), sync },
  });
  return { store, cache, outbox, engine, release, sync, online, restored };
}

it.each([
  { expected_asset_id: 'other' }, { expected_fix_count: 1 }, { fix_record: { ...report, accepted_brain_conclusion: true } },
  { fix_record: { ...report, photos: ['older'] } }, { fix_record: { ...report, parts_used: [{ extra: 'unsupported' }] } },
])('leaves an incompatible repair for review %j', async body => {
  const { outbox } = await conflict();
  const rows = await outbox.all();
  rows[2]!.body_json = JSON.stringify({ expected_asset_id: 'typed', expected_fix_count: 0, fix_record: report, ...body });
  expect(reviewUnit(job.id, rows)).toBeNull();
});

it('will not delete unexplained attachments when replacing a refused setup', async () => {
  const { store, engine, outbox, release } = await conflict();
  await store.db.runAsync(`INSERT INTO local_attachments (local_ref, mutation_id, kind, content_type, local_uri, bytes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, ['local://report', 'close', 'photo', 'image/jpeg', 'file:///report.jpg', 80, job.opened_at]);
  await expect(engine.submit(replacement)).rejects.toThrow();
  expect(await outbox.all()).toHaveLength(3);
  expect(await outbox.attachments(['setup', 'close'])).toHaveLength(2);
  expect(release).not.toHaveBeenCalled();
});

it('finds a label only for its signed-in owner and exact failed unit, including after upload', async () => {
  const { store, outbox } = await conflict();
  expect(await outbox.refusedLabel(job.id, 'setup')).toBe(photo.localUri);
  expect(await outbox.refusedLabel(job.id, 'select')).toBeNull();
  expect(await outbox.refusedLabel('another', 'setup')).toBeNull();
  expect(await new Outbox(store, 'someone').refusedLabel(job.id, 'setup')).toBeNull();
  const [capture] = await outbox.attachments(['setup']);
  await outbox.markUploaded(capture!, 'stored/photo');
  expect(await outbox.refusedLabel(job.id, 'setup')).toBe(photo.localUri);
  await store.db.runAsync('UPDATE local_attachments SET uploaded_key = ? WHERE mutation_id = ?', ['other', 'setup']);
  expect(await outbox.refusedLabel(job.id, 'setup')).toBeNull();
});

async function failedScan(withReport: boolean) {
  const { store, outbox } = await conflict(withReport);
  const [capture] = await outbox.attachments(['setup']);
  await outbox.markUploaded(capture!, 'expired/upload');
  await outbox.markSyncing(['setup']);
  await outbox.needsAttention('setup', 404, { code: 'upload_not_found' }, 'Unavailable');
  return { store, outbox };
}

const confirmedLabel = { creation: 'setup', link: 'select' };

it('removes only a confirmed missing label while keeping the original unit, link and report', async () => {
  const { outbox, store } = await failedScan(true);
  const omit = { withoutPhoto: { ...confirmedLabel, report: 'close' } };
  const original = await outbox.all();
  mockExists.mockReturnValue(true);
  expect(await outbox.retry('setup', omit)).toBe(false);
  expect(mockExists).toHaveBeenCalledWith(photo.localUri);
  mockExists.mockReturnValue(false);
  expect(await new Outbox(store, 'other').retry('setup', omit)).toBe(false);
  expect(await outbox.retry('select', omit)).toBe(false);
  expect(await outbox.retry('setup', { withoutPhoto: confirmedLabel })).toBe(false);
  expect(await outbox.retry('setup', { withoutPhoto: { ...omit.withoutPhoto, link: 'other' } })).toBe(false);
  expect(await outbox.all()).toEqual(original);
  expect(await outbox.retry('setup', omit)).toBe(true);
  expect(await outbox.retry('setup', omit)).toBe(false);
  expect(await outbox.attachments(['setup'])).toEqual([]);
  const rows = await outbox.pending(5);
  expect(rows.map(row => row.id)).toEqual(['setup', 'select', 'close']);
  expect(JSON.parse(rows[0]!.body_json)).toEqual({ ...JSON.parse(original[0]!.body_json), nameplate_photo_key: null });
  expect(rows[1]).toMatchObject({ body_json: original[1]!.body_json, if_match: '"3"', idempotency_key: 'select' });
  expect(rows[2]?.body_json).toBe(original[2]!.body_json);
});

it('can save a reviewed older scan with no remaining local attachment', async () => {
  const { outbox, store } = await failedScan(false);
  await store.db.runAsync('DELETE FROM local_attachments WHERE mutation_id = ?', ['setup']);
  await outbox.needsAttention('setup', 410, { code: 'file_missing' }, 'No file');
  expect(await outbox.retry('setup', { withoutPhoto: confirmedLabel })).toBe(true);
  expect(JSON.parse((await outbox.get('setup'))!.body_json)).toMatchObject({ serial: 'Ac23', nameplate_photo_key: null });
  expect((await outbox.pending(5)).map(row => row.id)).toEqual(['setup', 'select']);
});

it('never strips evidence for a different refusal or a changed attachment', async () => {
  const { outbox, store } = await failedScan(false);
  mockExists.mockReturnValue(false);
  await store.db.runAsync('UPDATE local_attachments SET uploaded_key = ? WHERE mutation_id = ?', ['different', 'setup']);
  expect(await outbox.retry('setup', { withoutPhoto: confirmedLabel })).toBe(false);
  await outbox.needsAttention('setup', 404, { code: 'not_found' }, 'No access');
  expect(await outbox.retry('setup', { withoutPhoto: confirmedLabel })).toBe(false);
  expect(await outbox.attachments(['setup'])).toHaveLength(1);
});

it('opens the retained label only for its owner and the failed upload', async () => {
  const { store, outbox } = await failedScan(false);
  expect(await outbox.refusedLabel(job.id, 'setup')).toBe(photo.localUri);
  expect(await outbox.refusedLabel('other', 'setup')).toBeNull();
  expect(await new Outbox(store, 'other').refusedLabel(job.id, 'setup')).toBeNull();
  await outbox.needsAttention('setup', 404, { code: 'not_found' }, 'No access');
  expect(await outbox.refusedLabel(job.id, 'setup')).toBeNull();
});

it.each(['setup', 'select'])('never leaves an orphan after discarding %s with a missing upload', async id => {
  const { outbox } = await failedScan(false);
  const pair = { creation: 'setup', link: 'select' };
  expect(await outbox.discard(id)).toBeNull();
  expect(await outbox.discard(id, { ...pair, link: 'other' })).toBeNull();
  expect(await outbox.discard(id, pair)).toEqual([photo.localUri]);
  expect(await outbox.all()).toEqual([]);
});

it('keeps the dependent report and both changes until the technician reviews that report', async () => {
  const { outbox } = await failedScan(true);
  const pair = { creation: 'setup', link: 'select' };
  expect(await outbox.discard('setup', pair)).toBeNull();
  expect(await outbox.discard('select')).toBeNull();
  expect(await outbox.all()).toHaveLength(3);
  expect(await outbox.discard('close')).toEqual([]);
  expect(await outbox.discard('select', pair)).toEqual([photo.localUri]);
});

it('does not return the old label after a replacement', async () => {
  const { outbox, engine } = await conflict();
  await engine.submit(replacement);
  expect(await outbox.refusedLabel(job.id, 'setup')).toBeNull();
});

it('replaces a refused setup once, preserving the entire manual report as a draft even after a second refusal', async () => {
  const { store, outbox, release, engine, sync, online, restored } = await conflict();
  await expect(engine.submit(replacement)).resolves.toMatchObject({ state: 'queued', reason: 'offline' });
  const restarted = new Outbox(store, 'tech');
  expect((await restarted.all()).map(row => row.id)).toEqual(['approve']);
  expect(await restarted.attachments(['setup'])).toHaveLength(0);
  expect(release).toHaveBeenCalledWith([photo.localUri]);
  expect(restored).toHaveBeenCalledTimes(1);
  expect((await outbox.status()).lastSyncedAt).toBeNull();
  const draft = await readRepairDraft(store, 'tech', context);
  expect(draft?.status).toBe('ready');
  expect(draft?.form.unitRefrigerant).toBe('R-410A');
  expect(draft?.form.verification).toBe('No vibration');
  expect(draft?.form.service_result).toBeUndefined();
  expect(toFixInput(draft!.form, { id: 'saved', accepted: false })).toEqual({ ...report, service_result: undefined, notes: 'Checked cover' });
  expect((await readRepairDraft(store, 'tech', { ...context, assetId: 'other' }))?.status).toBe('changed');
  online.value = true;
  await engine.trigger('online');
  expect(sync).toHaveBeenCalledTimes(1);
  expect(sync).toHaveBeenCalledWith([{
    id: 'approve', resource_id: 'visit', idempotency_key: 'approve', method: 'PATCH',
    path: '/v1/jobs/visit', if_match: '"3"', body: { asset_id: unit.id },
  }], expect.objectContaining({ aborted: false, addEventListener: expect.any(Function) }));
  expect((await outbox.all()).map(row => [row.id, row.last_status_code])).toEqual([['approve', 412]]);
  expect((await readRepairDraft(store, 'tech', context))?.form.action).toBe(report.action);
});

it.each(['setup', 'select'])('requires a fresh joint confirmation to discard %s', async id => {
  const { outbox, store } = await conflict(false);
  const pair = { creation: 'setup', link: 'select' };
  expect(await outbox.discard(id)).toBeNull();
  expect(await outbox.discard(id, { ...pair, link: 'elsewhere' })).toBeNull();
  expect(await new Outbox(store, 'other').discard(id, pair)).toBeNull();
  expect(await outbox.all()).toHaveLength(2);
  expect(await outbox.discard(id, pair)).toEqual([photo.localUri]);
  expect(await outbox.all()).toHaveLength(0);
  expect(await outbox.discard(id, pair)).toBeNull();
  expect((await outbox.status()).lastSyncedAt).toBeNull();
});

it('never discards an unsent report or separates it from its equipment by confirming an old sheet', async () => {
  const { outbox } = await conflict();
  const pair = { creation: 'setup', link: 'select' };
  expect(await outbox.discard('setup', pair)).toBeNull();
  expect(await outbox.discard('select')).toBeNull();
  expect(await outbox.all()).toHaveLength(3);
  expect(await outbox.discard('close')).toEqual([]);
  expect(await outbox.all()).toHaveLength(2);
  expect(await outbox.discard('select', pair)).toEqual([photo.localUri]);
});

it('keeps a requeued setup if an older discard sheet is still open', async () => {
  const { outbox } = await conflict(false);
  await outbox.retry('setup');
  expect(await outbox.discard('setup', { creation: 'setup', link: 'select' })).toBeNull();
  expect(await outbox.pending(2)).toHaveLength(2);
});

const incomplete = {
  ...emptyFix('R-407C'), action: '  Work in progress ', pendingCode: 'e7',
  parts: [{ key: 'first', part_number: 'M-12', description: 'Grille', quantity: '1,' }],
  refrigerant: [{ key: 'next', refrigerant: 'r410', recovered: '0', charged: '0,25' }],
};
const typedContext = jobRepairContext(job, 'typed');

it('keeps the unfinished fields exactly as reviewed when the technician confirms a matching unit', async () => {
  const { store, engine, restored, outbox } = await conflict(false);
  await writeRepairDraft(store, 'tech', typedContext, { form: incomplete, after: null });
  const read = await readRepairDraft(store, 'tech', typedContext);
  expect(read!.form.parts[0]!.key).not.toEqual('first');
  await engine.submit({ ...replacement, replaceUnit: { creation: 'setup', link: 'select', draft: read!.form } });
  expect(restored).toHaveBeenCalledTimes(1);
  expect((await outbox.all()).map(item => JSON.parse(item.body_json))).toEqual([{ asset_id: 'existing' }]);
  expect(await readRepairDraft(store, 'tech', context)).toMatchObject({
    status: 'ready', form: {
      unitRefrigerant: 'R-410A', action: '  Work in progress ', pendingCode: 'e7',
      parts: [{ part_number: 'M-12', quantity: '1,' }], refrigerant: [{ charged: '0,25' }],
    },
  });
});

it.each(['another unit', 'reopened', 'new diagnosis', 'updated', 'deleted', 'queued report'])(
  'never overwrites an unfinished draft or removes the setup after %s', async reason => {
    const { store, engine, release, outbox } = await conflict(reason === 'queued report');
    const source = { ...typedContext, assetId: reason === 'another unit' ? 'other' : typedContext.assetId,
      fixCount: reason === 'reopened' ? 1 : 0, proposal: reason === 'new diagnosis' ? 5 : null };
    if (reason !== 'deleted') await writeRepairDraft(store, 'tech', source, {
      form: reason === 'updated' ? { ...incomplete, action: 'Edited since review' } : incomplete, after: null,
    });
    const before = await outbox.all();
    const approve = { ...replacement, replaceUnit: { creation: 'setup', link: 'select', draft: incomplete,
      report: reason === 'queued report' ? 'close' : undefined } };
    await expect(engine.submit(approve)).rejects.toThrow();
    expect(release).not.toHaveBeenCalled();
    expect(await outbox.all()).toEqual(before);
    expect((await readRepairDraft(store, 'tech', source))?.form.action).toBe(
      reason === 'deleted' ? undefined : reason === 'updated' ? 'Edited since review' : incomplete.action);
  },
);

it('can replace a pair without a report and cannot replay the confirmation', async () => {
  const { outbox, store, engine, release } = await conflict(false);
  const approve = { ...replacement, replaceUnit: { creation: 'setup', link: 'select' } };
  await engine.submit(approve);
  await expect(engine.submit({ ...approve, id: 'again', idempotencyKey: 'again' })).rejects.toThrow();
  expect((await outbox.all()).map(row => row.id)).toEqual(['approve']);
  expect(release).toHaveBeenCalledTimes(1);
  expect(await readRepairDraft(store, 'tech', context)).toBeNull();
});

it.each(['owner', 'assignee', 'version', 'unit', 'site', 'repair', 'closed', 'diagnosis', 'different unit', 'new draft',
  'lost report', 'hidden edit', 'requeued', 'foreign unit', 'earlier link', 'full disk'])(
  'leaves all saved work and files alone on %s', async reason => {
    const { engine, release, outbox, cache, store, restored } = await conflict();
    const change = structuredClone(replacement);
    if (reason === 'owner') await cache.putMeta(cacheOwnerKey, 'someone');
    if (reason === 'assignee') await cache.put('cached_jobs', job.id, { ...job, assigned_to: 'other' });
    if (reason === 'version') await cache.put('cached_jobs', job.id, { ...job, version: 5 });
    if (reason === 'unit') await cache.put('cached_assets', unit.id, { ...unit, serial: 'AC23' });
    if (reason === 'site') await cache.put('cached_assets', unit.id, { ...unit, site_id: 'changed' });
    if (reason === 'repair') await cache.put('cached_jobs', job.id, { ...job, fix_record_ids: ['earlier'] });
    if (reason === 'closed') await cache.put('cached_jobs', job.id, { ...job, status: 'closed' });
    if (reason === 'diagnosis') await cache.put('cached_jobs', job.id, { ...job,
      session: { id: 'diagnosis', status: 'active', created_at: job.opened_at, job_id: job.id } });
    if (reason === 'different unit') change.body.asset_id = 'other';
    if (reason === 'new draft') await writeRepairDraft(store, 'tech', context, {
      form: { ...emptyFix(), action: 'Newer report' }, after: null,
    });
    if (reason === 'lost report') delete change.replaceUnit!.report;
    if (reason === 'hidden edit') change.body.reported_fault = 'Changed';
    if (reason === 'requeued') await outbox.retry('setup');
    if (reason === 'foreign unit') change.unitPreview!.id = 'foreign';
    if (reason === 'earlier link') change.replaceUnit!.link = 'another';
    if (reason === 'full disk') await store.db.execAsync(`
      CREATE TRIGGER disk_full BEFORE INSERT ON outbox_mutations BEGIN SELECT RAISE(ABORT, 'No space'); END;`);
    const rows = await outbox.all();
    await expect(engine.submit(change)).rejects.toThrow();
    expect(await outbox.all()).toEqual(rows);
    expect(await outbox.attachments(['setup'])).toHaveLength(1);
    expect(release).not.toHaveBeenCalled();
    expect(restored).not.toHaveBeenCalled();
    const draft = await readRepairDraft(store, 'tech', context);
    expect(draft?.form.action).toBe(reason === 'new draft' ? 'Newer report' : undefined);
  },
);
