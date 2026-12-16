import type { InfiniteData, QueryClient } from '@tanstack/react-query';

import { ContractError } from '@/api/errors';
import {
  AbandonReceiptSchema, AssetSchema, FixRecordSchema, JobSchema, SessionPositionSchema, SiteSchema,
  type AssetDetail, type Job, type JobDetail, type SessionEvent, type SessionPosition, type SessionWithEvents, type Site, type SyncResult,
} from '@/api/schemas';
import { repairDraftKey } from '@/features/fix/repairDraftStore';
import { cardEvent, mergeEvents } from '@/features/session/events';
import { stopFrom } from '@/features/session/safety';
import { clearReadingDraft } from '@/features/session/readingDraftStore';

import type { DocumentTable } from './cache';
import { ownsData, type LocalStore, type SqlDatabase } from './database';
import { parseBody, type OutboxRow } from './outbox';
import { newerUnit } from './locations';
import { siteDraftKey } from './siteDrafts';
import { refreshUnitHistory } from './unitHistory';

type Page<T> = { items: T[]; next_cursor?: string | null };
type StoredPage<T> = { payload: Page<T>; savedAt: string };

async function read<T>(db: SqlDatabase, table: DocumentTable, id: string): Promise<T | undefined> {
  const row = await db.getFirstAsync<{ payload_json: string }>(`SELECT payload_json FROM ${table} WHERE id = ?`, [id]);
  return row ? JSON.parse(row.payload_json) as T : undefined;
}

function updatePage<T extends { id: string }>(page: Page<T>, item: T, include: boolean, insert: boolean): Page<T> {
  const index = page.items.findIndex(old => old.id === item.id);
  if (index < 0) return include && insert ? { ...page, items: [item, ...page.items] } : page;
  const items = page.items.slice();
  if (include) items[index] = item;
  else items.splice(index, 1);
  return { ...page, items };
}

type ReceiptRequest = Pick<OutboxRow, 'path' | 'resource_id' | 'body_json' | 'unit_preview_json'>;

function matchesEvent(action: string, sent: Record<string, unknown>, event: SessionEvent) {
  if (action === 'events') {
    const payload = sent.payload as { for_card_seq?: unknown } | undefined;
    return event.id === sent.id && event.kind === sent.kind && event.payload.for_card_seq === payload?.for_card_seq;
  }
  if (action === 'conclusion') {
    const kind = sent.decision === 'accept' ? 'conclusion_accepted' : sent.decision === 'reject' ? 'conclusion_rejected' : null;
    return event.id === sent.event_id && event.kind === kind &&
      (sent.card_seq === undefined || event.payload.card_seq === sent.card_seq);
  }
  return action === 'abandon' && event.id === sent.event_id &&
    event.payload.reason === sent.reason && event.payload.note === sent.note;
}

/** A direct online start may be the last reply before the phone loses coverage.
 * Use the same transaction and publication order as a queued session change. */
export async function rememberSessionStart(
  client: QueryClient, store: LocalStore, userId: string, job: JobDetail, position: SessionPosition, signal: AbortSignal,
): Promise<'saved' | 'storage' | 'changed'> {
  const { session } = position;
  if (signal.aborted || !session.id || session.job_id !== job.id || !job.asset_id ||
      (session.status !== 'active' && session.status !== 'concluded')) return 'changed';
  const publish = await store.transaction(async db => {
    if (!await ownsData(db, userId) || signal.aborted) return;
    const current = await read<JobDetail>(db, 'cached_jobs', job.id);
    if (!current || current.id !== job.id || current.asset_id !== job.asset_id ||
        (current.assigned_to && current.assigned_to !== userId) ||
        (current.status !== 'open' && current.status !== 'in_progress') ||
        current.ended_diagnoses?.some(log => log.id === session.id)) return;
    const previous = current.session;
    if (previous && (previous.id === session.id
      ? previous.status === 'closed' || previous.status === 'abandoned'
      : Date.parse(previous.created_at) > Date.parse(session.created_at))) return;

    return saveReceipt(client, userId, db, {
      path: '/v1/sessions', resource_id: session.id,
      body_json: JSON.stringify({ job_id: job.id, expected_asset_id: job.asset_id }),
    }, { body: position });
  }).catch(() => null);
  if (signal.aborted || publish === undefined) return 'changed';
  if (publish === null) return 'storage';
  publish();
  return 'saved';
}

/** Runs inside the transaction removing a mutation. Publish only after it commits.
 * A successful write may be the last response the phone gets for the whole visit.
 */
export async function saveReceipt(client: QueryClient, userId: string, db: SqlDatabase, row: ReceiptRequest, result: Pick<SyncResult, 'body'>) {
  const now = new Date().toISOString();
  const publish: (() => void)[] = [];
  const [, , resource, target, action] = row.path.split('/');
  const invalid = () => new ContractError(row.path, 'Unexpected sync receipt');

  async function put<T extends { id: string }>(table: DocumentTable, key: string, value: T) {
    await db.runAsync(`INSERT OR REPLACE INTO ${table} (id, payload_json, updated_at) VALUES (?, ?, ?)`, [value.id, JSON.stringify(value), now]);
    publish.push(() => client.setQueryData([key, value.id], value));
  }

  async function doc(key: string, payload: object, savedAt = now) {
    await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [`doc:${key}`, JSON.stringify({ payload, savedAt })]);
  }

  async function clearReading(sessionId: string, cardSeq?: number) {
    await clearReadingDraft(db, userId, sessionId, cardSeq);
    publish.push(() => { void client.invalidateQueries({ queryKey: ['reading-draft', userId, sessionId] }); });
  }

  async function clearJobDrafts(jobId: string) {
    await db.runAsync('DELETE FROM sync_meta WHERE key IN (?, ?)', [
      siteDraftKey(userId, jobId), repairDraftKey(userId, 'job', jobId),
    ]);
  }

  async function saveJob(job: JobDetail, insert = false) {
    await put('cached_jobs', 'job', job);
    if (job.status === 'cancelled' || job.status === 'closed') {
      await clearJobDrafts(job.id);
    } else if (job.asset_id) {
      await db.runAsync('DELETE FROM sync_meta WHERE key = ?', [siteDraftKey(userId, job.id)]);
    }
    const summary = JobSchema.parse(job);
    const mine = job.assigned_to === userId;
    const pages = await db.getAllAsync<{ key: string; value: string }>("SELECT key, value FROM sync_meta WHERE key GLOB 'doc:jobs:*'", []);
    if (insert && mine && !pages.some(p => p.key === 'doc:jobs:me')) await doc('jobs:me', { items: [summary] });
    for (const { key, value } of pages) {
      const stored = JSON.parse(value) as StoredPage<Job>;
      const include = mine || key.startsWith('doc:jobs:anyone');
      const first = key === 'doc:jobs:me' || key === 'doc:jobs:anyone';
      const next = updatePage(stored.payload, summary, include, insert && first);
      if (next !== stored.payload) await doc(key.slice(4), next, stored.savedAt);
    }
    publish.push(() => {
      refreshUnitHistory(client, new Map([[job.id, job]]));
      for (const scope of ['me', 'anyone']) {
        client.setQueryData<InfiniteData<Page<Job>>>(['jobs', scope], current => current && ({
          ...current,
          pages: current.pages.map((page, i) => updatePage(page, summary, mine || scope === 'anyone', insert && i === 0)),
        }));
      }
    });
  }

  if (action === 'close' || resource === 'fix-records') {
    const fix = FixRecordSchema.parse(result.body);
    const expected = resource === 'jobs' ? fix.job_id : resource === 'sessions' ? fix.session_id : fix.id;
    if (target !== expected) throw invalid();
    if (action === 'close') {
      const { expected_asset_id, fix_record } = parseBody(row);
      if (expected_asset_id && expected_asset_id !== fix.asset_id) throw invalid();
      if (fix_record && (fix_record as { id?: string }).id !== fix.id) throw invalid();
    }
    // Replay returns the original response, even after a lead edits the
    // report or reopens the job. Keep any later accepted work on the phone.
    const newer = await db.getFirstAsync<{ value: string }>(
      `SELECT value FROM sync_meta WHERE key = ? AND json_valid(value)
        AND json_extract(value, '$.payload.version') > ?`, [`doc:fix:${fix.id}`, fix.version]);
    const stored = newer && FixRecordSchema.safeParse(JSON.parse(newer.value).payload);
    const latest = stored?.success && stored.data.id === fix.id && stored.data.job_id === fix.job_id &&
      stored.data.asset_id === fix.asset_id ? stored.data : fix;
    if (latest === fix) await doc(`fix:${fix.id}`, fix);
    publish.push(() => client.setQueryData(['fix-record', fix.id], latest));
    const job = await read<JobDetail>(db, 'cached_jobs', fix.job_id);
    const alreadySeen = job?.fix_record_id === fix.id || job?.fix_record_ids?.includes(fix.id);
    // A detail read may beat the close reply. Finish its list and draft
    // cleanup only if this is still the job's current close.
    const currentClose = job?.status === 'closed' && job.fix_record_id === fix.id;
    const closing = action === 'close' && (!alreadySeen || currentClose);
    if (action === 'close' && fix.session_id) {
      const current = await read<SessionWithEvents>(db, 'cached_sessions', fix.session_id);
      if (current && current.job_id !== fix.job_id) throw invalid();
      await clearReading(fix.session_id);
      if (current) await put('cached_sessions', 'session', { ...current, status: 'closed' });
    }
    // Expiry clears job reads but keeps the queued close and the owner's drafts.
    if (!job && action === 'close') await clearJobDrafts(fix.job_id);
    if (job && closing) {
      await saveJob({
        ...job, status: 'closed', closed_at: fix.confirmed_at, fix_record_id: fix.id,
        fix_record_ids: [...new Set([fix.id, ...(job.fix_record_ids ?? [])])],
        session: job.session && job.session.id === fix.session_id ? { ...job.session, status: 'closed' } : job.session,
      });
    }
    const unit = await read<AssetDetail>(db, 'cached_assets', fix.asset_id);
    if (unit) {
      const details = { root_cause: latest.root_cause, outcome: latest.outcome };
      const report = { ...details, fix_record_id: fix.id, session_id: fix.session_id };
      const history = unit.history.map(entry => {
        if (entry.job_id !== fix.job_id) return entry;
        if (closing && entry.fix_record_id !== fix.id) return { ...entry, ...report, status: 'closed' as const };
        return entry.fix_record_id === fix.id ? { ...entry, ...details } : entry;
      });
      if (closing && job && !history.some(entry => entry.job_id === job.id)) {
        history.unshift({ job_id: job.id, opened_at: job.opened_at, status: 'closed', reported_fault: job.reported_fault, can_open_job: true, ...report });
        history.sort((a, b) => b.opened_at.localeCompare(a.opened_at) || b.job_id.localeCompare(a.job_id));
      }
      await put('cached_assets', 'asset', { ...unit, history });
    }
  } else if (resource === 'jobs') {
    const job = JobSchema.parse(result.body);
    if (job.id !== (target ?? row.resource_id)) throw invalid();
    const old = await read<JobDetail>(db, 'cached_jobs', job.id);
    if (!old || old.version <= job.version) {
      const linked = job.asset_id;
      let asset = linked && old?.asset?.id === linked ? old.asset : null;
      if (linked && !asset) {
        asset = await read<AssetDetail>(db, 'cached_assets', linked) ?? null;
        if (row.unit_preview_json && parseBody(row).asset_id === linked) {
          const preview = AssetSchema.safeParse(parseBody({ body_json: row.unit_preview_json }));
          if (preview.success && preview.data.id === linked && (!asset || newerUnit(preview.data, asset))) asset = preview.data;
        }
      }
      await saveJob({ ...old, ...job, asset }, !target);
    }
  } else if (resource === 'sessions') {
    const ending = action === 'abandon' ? AbandonReceiptSchema.parse(result.body) : null;
    const { session: received, event, card } = ending ?? SessionPositionSchema.parse(result.body);
    if (ending && received.status !== 'abandoned') throw invalid();
    if (received.id !== (target ?? row.resource_id)) throw invalid();
    const old = await read<SessionWithEvents>(db, 'cached_sessions', received.id);
    if (old && old.job_id !== received.job_id) throw invalid();
    // Starts and older abandon replies may have only a session header.
    if (action && !event && !ending) throw invalid();
    if (action && event) {
      const collision = old?.events.some(e =>
        (e.seq === event.seq && e.id !== event.id) || (e.id === event.id && e.seq !== event.seq));
      if (collision || !Number.isSafeInteger(event.seq) || event.seq < 2 || card?.seq === event.seq ||
          event.actor !== 'tech' || (event.actor_user_id ?? userId) !== userId ||
          !matchesEvent(action, parseBody(row), event)) throw invalid();
    }
    const job = await read<JobDetail>(db, 'cached_jobs', received.job_id);
    // A second phone may have ended this diagnosis while the reply was in
    // flight. Keep the accepted event without restoring the old controls.
    const ended = [received, old, job?.session].find(s =>
      s?.id === received.id && (s.status === 'closed' || s.status === 'abandoned'));
    const knownEnd = job?.ended_diagnoses?.find(log => log.id === received.id && log.job_id === received.job_id);
    const session = ended ? { ...received, status: ended.status, step_count: ended.step_count ?? received.step_count }
      : knownEnd ? { ...received, status: 'abandoned' as const } : received;
    if (!target && old && (old.step_count ?? 0) > (session.step_count ?? 0)) {
      session.step_count = old.step_count;
    }
    const fromServer = event ? [event] : [];
    const events = mergeEvents(fromServer, mergeEvents(old?.events ?? [], card ? [cardEvent(card)] : []));
    const equipment = ending?.equipment ?? old?.equipment_at_start;
    await put('cached_sessions', 'session', { ...session, events, equipment_at_start: equipment });
    if (session.status === 'abandoned' || session.status === 'closed') {
      await clearReading(session.id);
      await db.runAsync('DELETE FROM sync_meta WHERE key = ?', [repairDraftKey(userId, 'session', session.id)]);
    } else if (event && (event.kind === 'reading' || event.kind === 'skip') && typeof event.payload.for_card_seq === 'number') {
      await clearReading(session.id, event.payload.for_card_seq);
    }
    // A delayed start must not replace a newer diagnosis after a restart.
    const restart = !target && !ended && !knownEnd && (job?.status === 'open' || job?.status === 'in_progress') &&
      (!job.session || Date.parse(session.created_at) >= Date.parse(job.session.created_at));
    if (job && (!job.session || session.id === job.session.id || restart)) {
      const updated = { ...job, session };
      if (!target && job.status === 'open') updated.status = 'in_progress';
      if (ending?.event) {
        const safety = knownEnd?.safety_reported || Number.isFinite(stopFrom(events));
        updated.ended_diagnoses = [
          { id: session.id, job_id: job.id, ended_at: ending.event.created_at, reason: ending.event.payload.reason,
            ...(safety ? { safety_reported: true } : {}) },
          ...(job.ended_diagnoses ?? []).filter(log => log.id !== session.id),
        ];
      }
      await saveJob(updated);
    }
  } else if (resource === 'assets') {
    const asset = AssetSchema.parse(result.body);
    if (asset.id !== (target ?? parseBody(row).id ?? row.resource_id)) throw invalid();
    const current = await read<AssetDetail>(db, 'cached_assets', asset.id);
    if (!current || current.version <= asset.version) {
      await put('cached_assets', 'asset', { ...current, ...asset, history: current?.history ?? [] });
    }
  } else if (resource === 'sites') {
    const site = SiteSchema.parse(result.body);
    if (site.id !== (target ?? parseBody(row).id ?? row.resource_id)) throw invalid();
    const saved = await db.getFirstAsync<{ value: string }>("SELECT value FROM sync_meta WHERE key = 'doc:sites'", []);
    const page = saved ? (JSON.parse(saved.value) as StoredPage<Site>).payload : { items: [] };
    const next = updatePage(page, site, true, true);
    await doc('sites', next);
    publish.push(() => client.setQueryData(['sites'], next));
  } else {
    throw invalid();
  }
  return () => publish.forEach(commit => commit());
}
