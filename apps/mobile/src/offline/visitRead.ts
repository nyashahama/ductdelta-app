import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query';

import { ContractError, recordUnavailable } from '@/api/errors';
import type { JobDetail } from '@/api/schemas';

import { cachedRead, type Cache, type Cached, type JobPage, type VisitKey } from './cache';

function mayIncludeJob(query: Query, id: string): boolean {
  const [kind] = query.queryKey;
  if (kind === 'jobs' || kind === 'job-search' || kind === 'saved-visits') return true;
  if (kind !== 'session' && kind !== 'fix-record') return false;
  // Until that first response lands we don't know the parent job.
  const record = query.state.data as { job_id?: string } | undefined;
  return !record?.job_id || record.job_id === id;
}

function removeFromScreens(client: QueryClient, key: VisitKey) {
  const [kind, id] = key;
  // Removing an active query outright also cancels the error its screen
  // needs to show. Clear the old value and let the refusal reach the screen.
  if (client.getQueryData(key)) client.setQueryData(key, null);
  if (kind !== 'job') return;
  client.setQueriesData({ queryKey: ['job', id, 'opening'] }, null);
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

export async function readVisit<T extends { id: string }>(
  cache: Cache, client: QueryClient, key: VisitKey, fetcher: () => Promise<T>,
  signal?: AbortSignal,
): Promise<Cached<T>> {
  const [kind, id] = key;
  const table = kind === 'job' ? 'cached_jobs' : 'cached_sessions';
  const startedAt = Date.now();
  try {
    return await cachedRead<T>(
      async () => {
        const value = await fetcher();
        if (value.id !== id) throw new ContractError(kind, 'Received a different record');
        return value;
      },
      () => kind === 'fix-record' ? cache.getDoc<T>(`fix:${id}`) : cache.get<T>(table, id),
      async value => {
        if (signal?.aborted) return;
        if (kind === 'fix-record') await cache.putDoc(`fix:${id}`, value);
        else await cache.put(table, id, value);
      },
    );
  } catch (error) {
    if (!recordUnavailable(error) || signal?.aborted) throw error;
    // A read started before a reassignment may still return the old job.
    // Stop it before clearing SQLite and the visible rows. Refresh only
    // interrupted requests whose screens are still observing them.
    const interrupted = kind === 'job' ? client.getQueryCache().findAll({
      predicate: query => query.state.fetchStatus !== 'idle' && mayIncludeJob(query, id),
    }) : [];
    if (interrupted.length) await client.cancelQueries({ predicate: query => interrupted.includes(query) });
    try {
      if (await cache.forgetVisit(key, startedAt) && !signal?.aborted) removeFromScreens(client, key);
    } finally {
      if (interrupted.length) void client.invalidateQueries({ predicate: query => interrupted.includes(query) });
    }
    throw error;
  }
}
