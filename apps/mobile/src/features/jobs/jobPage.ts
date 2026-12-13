import type { InfiniteData, QueryClient } from '@tanstack/react-query';

import type { JobDetail } from '@/api/schemas';
import type { Cache, JobPage } from '@/offline/cache';
import { refreshUnitHistory } from '@/offline/unitHistory';

import { matchesVisit, type Scope } from './jobSearch';

type JobList = { scope: Scope; history?: boolean; term?: string; storageKey?: string };

function listFilter(key: readonly unknown[], userId: string): JobList | undefined {
  const [kind, owner, view, filter] = key;
  if (kind === 'jobs' && (owner === 'me' || owner === 'anyone')) {
    if (view === 'history' && filter !== userId) return;
    return { scope: owner, history: view === 'history' };
  }
  if (owner !== userId || (view !== 'me' && view !== 'anyone')) return;
  if (kind === 'job-search' && typeof filter === 'string') return { scope: view, term: filter };
  if (kind === 'saved-visits') return { scope: view };
}

function stillListed(job: JobDetail, list: JobList, userId: string) {
  if (list.scope === 'me' && job.assigned_to && job.assigned_to !== userId) return false;
  if (list.history && job.status !== 'closed' && job.status !== 'cancelled') return false;
  return !list.term || matchesVisit(job, job, list.term.toLowerCase());
}

/** A job can change in dispatch between reading Day, History and Search.
 * Refresh only existing rows. Keep the list's age, cursors and scope. */
export function refreshListedJobs(client: QueryClient, userId: string | null, jobs: JobDetail[]) {
  if (!userId || !jobs.length) return;
  const latest = new Map(jobs.map(job => [job.id, job]));
  refreshUnitHistory(client, latest);
  for (const query of client.getQueryCache().findAll()) {
    const { data, status, dataUpdatedAt } = query.state;
    if (!data || status !== 'success') continue;
    const list = listFilter(query.queryKey, userId);
    if (!list) continue;
    const update = (items: JobDetail[]) => {
      if (!items.some(item => (latest.get(item.id)?.version ?? 0) > item.version)) return items;
      return items.flatMap(item => {
        const job = latest.get(item.id);
        if (!job || job.version <= item.version) return [item];
        return stillListed(job, list, userId) ? [job] : [];
      });
    };

    const options = { updatedAt: dataUpdatedAt };
    if (query.queryKey[0] === 'saved-visits') {
      const items = update(data as JobDetail[]);
      if (items !== data) client.setQueryData(query.queryKey, items, options);
      continue;
    }
    const stored = data as InfiniteData<JobPage>;
    const pages = stored.pages.map(page => {
      const items = update(page.items);
      return items === page.items ? page : { ...page, items };
    });
    if (pages.some((page, index) => page !== stored.pages[index])) {
      client.setQueryData(query.queryKey, { ...stored, pages }, options);
    }
  }
}

/** Prime the same queries that the job screen, History and Library use.
 * Never publish an old account's page or supersede a later individual read. */
export async function saveJobPage(
  cache: Cache, client: QueryClient, list: JobList, page: JobPage, startedAt: number, signal: AbortSignal,
) {
  // A storage failure should not hide a valid online response.
  const saved = await cache.putJobPage(list.storageKey ?? null, page, startedAt, signal).catch(() => null);
  if (!saved || !cache.userId || signal.aborted) return page;
  const updates: JobDetail[] = [];
  for (const job of saved.fresh) {
    const key = ['job', job.id];
    const state = client.getQueryState<JobDetail>(key);
    if (state?.data && (state.data.version > job.version ||
      (state.data.version === job.version && state.dataUpdatedAt > startedAt))) continue;
    client.setQueryData(key, job);
    updates.push(job);
  }
  refreshListedJobs(client, cache.userId, updates);
  // SQLite can substitute a newer record for a stale page while the
  // request is in flight. That replacement may no longer match the list.
  const userId = cache.userId;
  const items = saved.current.filter((job, index) => job === page.items[index] || stillListed(job, list, userId));
  return { ...page, items };
}
