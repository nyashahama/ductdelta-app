import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query';

import { ContractError, recordUnavailable } from '@/api/errors';
import type { AssetDetail, JobDetail, SessionEvent } from '@/api/schemas';
import { mergeEvents } from '@/features/session/events';

import { cachedRead, documentTables, type Cache, type Cached, type JobPage, type RecordKey, type VisitKey } from './cache';

function mayIncludeJob(query: Query, id: string): boolean {
  const [kind] = query.queryKey;
  if (kind === 'jobs' || kind === 'job-search' || kind === 'saved-visits') return true;
  if (kind !== 'session' && kind !== 'fix-record') return false;
  // Until that first response lands we don't know the parent job.
  const record = query.state.data as { job_id?: string } | undefined;
  return !record?.job_id || record.job_id === id;
}

function removeFromScreens(client: QueryClient, key: RecordKey) {
  const [kind, id] = key;
  // Removing an active query outright also cancels the error its screen
  // needs to show. Clear the old value and let the refusal reach the screen.
  if (client.getQueryData(key)) client.setQueryData(key, null);
  client.setQueriesData({ queryKey: [...key, 'opening'] }, null);
  if (kind !== 'job') return;
  client.setQueriesData({ predicate: query => {
    const type = query.queryKey[0];
    const record = query.state.data as { job_id?: string } | undefined;
    return (type === 'session' || type === 'fix-record') && record?.job_id === id;
  } }, null);
  const keep = (job: JobDetail) => job.id !== id;
  for (const type of ['jobs', 'job-search']) {
    client.setQueriesData<InfiniteData<JobPage>>({ queryKey: [type] }, data => data && ({
      ...data, pages: data.pages.map(page => ({ ...page, items: page.items.filter(keep) })),
    }));
  }
  client.setQueriesData<JobDetail[]>({ queryKey: ['saved-visits'] }, jobs => jobs?.filter(keep));
}

type Snapshot = { id: string; version?: number; status?: string; events?: SessionEvent[] };

// Closing a visit can publish a receipt before its job version changes.
// Session events are append-only. A delayed read can still fill a gap.
function reconcile<T extends Snapshot>(fresh: T, previous: Cached<T> | undefined, current: Cached<T> | undefined): T {
  if (!current || current._offline || current.id !== fresh.id) return fresh;
  if (fresh.events && current.events) {
    const finished = (value: T) => value.status === 'closed' || value.status === 'abandoned';
    const ahead = (current.events.at(-1)?.seq ?? 0) > (fresh.events.at(-1)?.seq ?? 0);
    const header = !finished(fresh) && (finished(current) || ahead) ? current : fresh;
    return { ...header, events: mergeEvents(fresh.events, current.events) };
  }
  const difference = (current.version ?? 0) - (fresh.version ?? 0);
  return difference > 0 || (difference === 0 && current !== previous) ? current : fresh;
}

export async function readUnit(
  cache: Cache, client: QueryClient, id: string, fetcher: () => Promise<AssetDetail>, signal: AbortSignal,
): Promise<Cached<AssetDetail>> {
  const startedAt = new Date().toISOString();
  const unit = await readRecord(cache, client, ['asset', id], fetcher, () => cache.savedUnit(id), signal);
  // A job may have changed while this equipment request was in flight.
  if (unit._offline || signal.aborted) return unit;
  return cache.withLatestHistory(unit, startedAt).catch(() => unit);
}

export function readVisit<T extends Snapshot>(
  cache: Cache, client: QueryClient, key: VisitKey, fetcher: () => Promise<T>, signal?: AbortSignal,
) {
  const [kind, id] = key;
  const saved = () => kind === 'fix-record' ? cache.getDoc<T>(`fix:${id}`)
    : cache.get<T>(documentTables[kind], id);
  return readRecord(cache, client, key, fetcher, saved, signal);
}

async function readRecord<T extends Snapshot>(
  cache: Cache, client: QueryClient, key: RecordKey, fetcher: () => Promise<T>,
  saved: () => Promise<Cached<T> | null>, signal?: AbortSignal,
): Promise<Cached<T>> {
  const [kind, id] = key;
  const startedAt = Date.now();
  const latest = () => client.getQueryData<Cached<T>>(key);
  const previous = latest();
  let snapshot = previous;
  const current = () => !signal?.aborted && latest() === snapshot;
  try {
    const result = await cachedRead<T>(
      async () => {
        const value = await fetcher();
        if (value.id !== id) throw new ContractError(kind, 'Received a different record');
        snapshot = latest();
        return reconcile(value, previous, snapshot);
      },
      saved,
      async value => {
        if (!current()) return;
        if (kind === 'fix-record') await cache.putDoc(`fix:${id}`, value, current);
        else await cache.put(documentTables[kind], id, value, current);
      },
    );
    // A receipt can also commit while this write waits in the SQLite queue.
    if (result._offline || signal?.aborted || current()) return result;
    const updated = latest();
    const merged = reconcile(result, snapshot, updated);
    if (kind === 'session' && updated?.events && !updated._offline) {
      // The stream queued its own copy before it knew about a gap this
      // response filled. Save the union only while that copy is current.
      await cache.put(documentTables[kind], id, merged, () => !signal?.aborted && latest() === updated).catch(() => undefined);
    }
    return merged;
  } catch (error) {
    if (!recordUnavailable(error) || signal?.aborted) throw error;
    // Record the refusal before awaiting cancellation or a busy database.
    const finish = cache.userId ? cache.refusals?.remember(cache.userId, key, startedAt) : undefined;
    // A read started before a reassignment may still return the old job.
    // Stop it before clearing SQLite and the visible rows. Refresh only
    // interrupted requests whose screens are still observing them.
    const interrupted = kind === 'job' ? client.getQueryCache().findAll({
      predicate: query => query.state.fetchStatus !== 'idle' && mayIncludeJob(query, id),
    }) : [];
    if (interrupted.length) await client.cancelQueries({ predicate: query => interrupted.includes(query) });
    try {
      const removed = await cache.forgetVisit(key, startedAt);
      // History and unit screens can keep a disabled offline index while online.
      // Drop stale links and cancel pending index reads even if navigation has
      // already unmounted the refused report. Active indexes reload from SQLite.
      if (removed && (kind === 'fix-record' || kind === 'job')) {
        void client.resetQueries({ queryKey: ['saved-reports', cache.userId] });
      }
      if (removed && !signal?.aborted) removeFromScreens(client, key);
      finish?.();
    } catch {
      // Do not substitute a storage error (or a cached fallback) for the
      // server's refusal. Reopen only after the saved copy is safe.
      cache.refusals?.onFailure();
    } finally {
      if (interrupted.length) void client.invalidateQueries({ predicate: query => interrupted.includes(query) });
    }
    throw error;
  }
}
