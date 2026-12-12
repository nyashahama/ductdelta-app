import type { InfiniteData, QueryClient } from '@tanstack/react-query';

import { ContractError, recordUnavailable } from '@/api/errors';
import type { JobDetail } from '@/api/schemas';

import { cachedRead, type Cache, type Cached, type JobPage, type VisitKey } from './cache';

function removeFromScreens(client: QueryClient, key: VisitKey) {
  const [kind, id] = key;
  // Removing an active query outright also cancels the error its screen
  // needs to show. Clear the old value and let the refusal reach the screen.
  if (client.getQueryData(key)) client.setQueryData(key, null);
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
      value => kind === 'fix-record' ? cache.putDoc(`fix:${id}`, value) : cache.put(table, id, value),
    );
  } catch (error) {
    if (recordUnavailable(error) && await cache.forgetVisit(key, startedAt) && !signal?.aborted) {
      removeFromScreens(client, key);
    }
    throw error;
  }
}
