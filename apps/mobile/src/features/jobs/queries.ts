import { useInfiniteQuery, useQueries, useQuery, useQueryClient, type QueryFunctionContext, type QueryKey } from '@tanstack/react-query';
import { useMemo } from 'react';

import type { ApiClient } from '@/api/client';
import { getAsset, getJob, listJobs, prefetchLibrary } from '@/api/endpoints';
import type { Asset, AssetDetail, Job, JobDetail } from '@/api/schemas';
import { ApiError, isOffline, recordUnavailable, retryableRead } from '@/api/errors';
import { useApi, useSignedIn } from '@/auth/session';
import { cachedRead, type Cache, type Cached, type JobPage } from '@/offline/cache';
import { savePageImages, type ManualDownload } from '@/offline/manualImages';
import { deletePageImages, localPageImages } from '@/offline/pageImages';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import type { OutboxRow } from '@/offline/outbox';
import { readVisit } from '@/offline/visitRead';

import { distinctJobs } from './day';
import { saveJobPage } from './jobPage';
import { savedVisits, type Scope } from './jobSearch';
import { dayManuals, loadDayManuals } from './manualDownloads';
import { mergeJobs, type JobListItem } from './queuedJobs';

type ReadState = { status: 'pending' | 'error' | 'success'; error: unknown; data: unknown };

function canShowCopy(live?: ReadState) {
  return !!live && !live.data && (live.status === 'pending' ||
    (live.error instanceof ApiError && retryableRead(live.error)));
}

/** Fill a slow first load or an outage without satisfying the live request.
 * An authoritative response always takes precedence. */
function useOpeningCopy<T>(key: QueryKey, live: ReadState, read: () => Promise<T | null>) {
  const { user } = useSignedIn();
  const online = useOnline();
  const enabled = canShowCopy(live);
  const copy = useQuery({
    queryKey: [...key, 'opening', user.id],
    enabled,
    gcTime: 0,
    retry: false,
    queryFn: async ({ client, signal }) => {
      // Avoid flashing a saved list or reading every job twice on a fast link.
      if (online && live.status === 'pending') await new Promise(resolve => setTimeout(resolve, 400));
      if (signal.aborted || !canShowCopy(client.getQueryState(key))) return null;
      return read();
    },
  });
  return enabled ? copy.data ?? undefined : undefined;
}

export function useJobs(assigned: 'me' | 'anyone') {
  const api = useApi();
  const { cache } = useData();
  const client = useQueryClient();
  const queryKey = ['jobs', assigned];
  const query = useInfiniteQuery({
    queryKey,
    refetchOnReconnect: 'always',
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }): Promise<Cached<JobPage>> => {
      const startedAt = Date.now();
      const key = pageParam ? `jobs:${assigned}:${pageParam}` : `jobs:${assigned}`;
      try {
        const page = await listJobs(api, { assigned, cursor: pageParam, view: 'day' }, signal);
        return saveJobPage(cache, client, key, page, startedAt, signal);
      } catch (error) {
        if (!pageParam && !signal.aborted && recordUnavailable(error)) {
          // A refetch retains the previous pages on error. Neither a retry
          // nor a subsequent loss of signal should revive a refused queue.
          client.setQueryData(queryKey, null);
          client.setQueriesData({ queryKey: [...queryKey, 'opening'] }, null);
          await cache.forgetJobPages(assigned, signal);
        }
        if (!isOffline(error)) throw error;
        const saved = await cache.savedJobPage(key);
        if (!saved) throw error;
        return saved;
      }
    },
    getNextPageParam: page => page.next_cursor || undefined,
  });
  const opening = useOpeningCopy(queryKey, query, async () => {
    const saved = await cache.savedJobPage(`jobs:${assigned}`);
    return saved?.items.length ? { pages: [saved], pageParams: [null] } : null;
  });
  const pages = recordUnavailable(query.error) && !query.isFetchNextPageError
    ? undefined : query.data?.pages ?? opening?.pages;
  const data = useMemo(() => pages && ({
    items: distinctJobs(pages),
    _offline: pages.find(page => page._offline)?._offline,
  }), [pages]);
  return { ...query, data };
}

export function usePastVisits(scope: Scope) {
  const { user } = useSignedIn();
  const { cache, store } = useData();
  const api = useApi();
  const online = useOnline();
  const query = useInfiniteQuery({
    queryKey: ['jobs', scope, 'history', user.id, online],
    initialPageParam: null as string | null,
    staleTime: 0,
    queryFn: async ({ client, pageParam, signal }): Promise<JobPage & { saved?: boolean }> => {
      if (online) {
        try {
          const startedAt = Date.now();
          const page = await listJobs(api, { assigned: scope, cursor: pageParam, view: 'history' }, signal);
          return saveJobPage(cache, client, null, page, startedAt, signal);
        } catch (error) {
          if (pageParam || !isOffline(error)) throw error;
        }
      }
      // Include a just-accepted closure even if History has never been opened.
      return { items: await savedVisits(store, user, scope), saved: true };
    },
    getNextPageParam: page => page.next_cursor || undefined,
  });
  const pages = query.data?.pages;
  const visits = useMemo(() => distinctJobs(pages ?? []), [pages]);
  return { ...query, visits, saved: !online || !!pages?.[0]?.saved };
}

export function useSavedReports(enabled: boolean) {
  const { cache } = useData();
  const { user } = useSignedIn();
  return useQuery({
    queryKey: ['saved-reports', user.id],
    queryFn: () => cache.savedReports(),
    enabled, staleTime: 0, gcTime: 0, retry: false,
  });
}

export function useSavedUnitLinks(id: string, enabled: boolean) {
  const { cache } = useData();
  const { user } = useSignedIn();
  return useQuery({
    queryKey: ['saved-reports', user.id, 'unit', id],
    queryFn: () => cache.savedUnitLinks(id),
    enabled, staleTime: 0, gcTime: 0, retry: false,
  });
}

function jobQuery(api: ApiClient, cache: Cache, id: string | undefined, listed?: JobListItem) {
  return {
    queryKey: ['job', id],
    // A page already contains each visit. Watch for local receipts, but
    // refresh these rows together on foreground, reconnect and pull-to-refresh.
    enabled: !!id && !listed?.local && listed?.fix_record_ids === undefined,
    refetchOnReconnect: listed ? false : 'always' as const,
    queryFn: ({ client, signal }: QueryFunctionContext) =>
      readVisit<JobDetail>(cache, client, ['job', id!], () => getJob(api, id!, signal), signal),
  };
}

export function useJob(id: string | undefined) {
  const { cache } = useData();
  const options = jobQuery(useApi(), cache, id);
  const query = useQuery(options);
  const opening = useOpeningCopy(options.queryKey, query, async () => id ? cache.get<JobDetail>('cached_jobs', id) : null);
  return { ...query, data: query.data ?? opening };
}

/** Also supports compact responses from servers without expanded lists. */
export function useJobDetails(jobs: JobListItem[]) {
  const api = useApi();
  const { cache } = useData();
  const results = useQueries({
    queries: jobs.map(job => ({ ...jobQuery(api, cache, job.id, job), staleTime: 60_000 })),
  });
  return results.map(({ data, error }, index) => {
    const listed = jobs[index]!;
    const detail = listed.fix_record_ids && (!data || listed.version > data.version) ? listed : data;
    return { data: detail, error };
  });
}

export function useListedJob(job: JobListItem) {
  return useJobDetails([job])[0]!;
}

export function useAsset(id: string | null | undefined) {
  const api = useApi();
  const { cache } = useData();
  return useQuery({
    queryKey: ['asset', id],
    enabled: !!id,
    queryFn: () =>
      cachedRead<AssetDetail>(
        () => getAsset(api, id!),
        () => cache.savedUnit(id!),
        (asset) => cache.put('cached_assets', asset.id, asset),
      ),
  });
}

export function useMergedJobs(server: Job[] | undefined, rows: OutboxRow[]): JobListItem[] {
  return useMemo(() => mergeJobs(server, rows), [server, rows]);
}

function manualQuery(api: ApiClient, cache: Cache, userId: string, model: string, id: string) {
  return {
    queryKey: ['library-download', userId, model],
    queryFn: async ({ signal, client }: QueryFunctionContext): Promise<'changed' | ManualDownload | null> => {
      const bundle = await prefetchLibrary(api, [id], signal);
      // The unit may have been corrected since this phone saved the job.
      if (bundle.equipment_model_id !== model) return 'changed';
      const retired = await cache.putLibrary(userId, model, bundle.pages, bundle.fault_codes);
      if (!retired) return null;
      deletePageImages(retired);
      for (const key of ['library-saved', 'library-offline', 'page-is-saved']) {
        void client.invalidateQueries({ queryKey: [key] });
      }
      try {
        return await savePageImages(cache, bundle.pages, signal);
      } finally {
        // Scans finish after the searchable text, and can displace old scans.
        if (!signal.aborted) {
          void client.invalidateQueries({ queryKey: ['library-saved'] });
          void client.invalidateQueries({ queryKey: ['page-is-saved'] });
          void client.invalidateQueries({ queryKey: ['page'], predicate: query => query.queryKey[2] === false });
        }
      }
    },
  };
}

// Opening a unit starts its download immediately or joins one already running.
export function useLibraryPrefetch(assets: (Asset | null | undefined)[]) {
  const { user } = useSignedIn();
  const api = useApi();
  const { cache } = useData();
  const online = useOnline();
  return useQueries({
    queries: dayManuals(assets).map(([model, id]) => ({
      ...manualQuery(api, cache, user.id, model, id),
      enabled: online,
      staleTime: (query: { state: { data: unknown } }) => query.state.data === 'saved' ? 300_000 : 0,
    })),
  });
}

export function useDayManuals(assets: (Asset | null | undefined)[]) {
  const { user } = useSignedIn();
  const api = useApi();
  const { cache } = useData();
  const online = useOnline();
  const plan = dayManuals(assets);
  useQuery({
    queryKey: ['day-manuals', user.id, online, plan],
    enabled: online && plan.length > 0,
    retry: false,
    staleTime: query => query.state.data ? 300_000 : 0,
    queryFn: ({ client, signal }) => loadDayManuals(plan, signal,
      model => cache.recentLibrary(model, localPageImages()),
      async (model, id) => {
        const result = await client.fetchQuery({ ...manualQuery(api, cache, user.id, model, id), staleTime: 0 });
        return result === 'saved';
      },
    ),
  });
}
