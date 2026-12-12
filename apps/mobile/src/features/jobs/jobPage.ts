import type { QueryClient } from '@tanstack/react-query';

import type { JobDetail } from '@/api/schemas';
import type { Cache, JobPage } from '@/offline/cache';

/** Prime the same queries that the job screen, History and Library use.
 * Never publish an old account's page or supersede a later individual read. */
export async function saveJobPage(
  cache: Cache, client: QueryClient, key: string | null, page: JobPage, startedAt: number, signal: AbortSignal,
) {
  // A storage failure should not hide a valid online response.
  const saved = await cache.putJobPage(key, page, startedAt, signal).catch(() => null);
  if (!saved || signal.aborted) return page;
  for (const job of saved.fresh) {
    const key = ['job', job.id];
    const state = client.getQueryState<JobDetail>(key);
    if (state && (state.dataUpdatedAt > startedAt || (state.data?.version ?? 0) > job.version)) continue;
    client.setQueryData(key, job);
  }
  return { ...page, items: saved.current };
}
