import { focusManager, useInfiniteQuery, useQueries, useQuery, useQueryClient, type QueryFunctionContext } from '@tanstack/react-query';
import { useMemo } from 'react';
import { Platform } from 'react-native';

import type { ApiClient } from '@/api/client';
import { getAsset, getJob, listJobs, prefetchLibrary } from '@/api/endpoints';
import type { Asset, Job, JobDetail } from '@/api/schemas';
import { isOffline, recordUnavailable, retryableRead } from '@/api/errors';
import { useApi, useSignedIn } from '@/auth/session';
import type { Cache, Cached, JobPage } from '@/offline/cache';
import { savePageImages, type ManualDownload } from '@/offline/manualImages';
import { deletePageImages, localPageImages } from '@/offline/pageImages';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import type { OutboxRow } from '@/offline/outbox';
import { useListAccess } from '@/offline/useListAccess';
import { useLastVisit, useOpeningCopy } from '@/offline/useOpeningCopy';
import { readUnit, readVisit } from '@/offline/visitRead';

import { distinctJobs } from './day';
import { refreshListedJobs, saveJobPage } from './jobPage';
import { savedVisits, type Scope } from './jobSearch';
import { dayManuals, loadDayManuals } from './manualDownloads';
import { mergeJobs, type JobListItem } from './queuedJobs';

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
        return saveJobPage(cache, client, { storageKey: key, scope: assigned }, page, startedAt, signal);
      } catch (error) {
        if (!pageParam && !signal.aborted && recordUnavailable(error)) {
          // A refetch retains the previous pages on error. Neither a retry
          // nor a subsequent loss of signal should revive a refused queue.
          client.setQueryData(queryKey, null);
          client.setQueriesData({ queryKey: [...queryKey, 'opening'] }, null);
          await cache.forgetJobPages(assigned);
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
  const lastUpdate = query.isRefetchError ? query.dataUpdatedAt : 0;
  const data = useMemo(() => pages && ({
    items: distinctJobs(pages),
    _offline: pages.find(page => page._offline)?._offline
      ?? (lastUpdate ? { savedAt: new Date(lastUpdate).toISOString() } : undefined),
  }), [pages, lastUpdate]);
  return { ...query, data };
}

export function usePastVisits(scope: Scope) {
  const { user } = useSignedIn();
  const { cache, store } = useData();
  const api = useApi();
  const online = useOnline();
  const queryKey = ['jobs', scope, 'history', user.id, online];
  const access = useListAccess(['history', scope]);
  const localHistory = async () => (await savedVisits(store, user, scope))
    .filter(job => job.status === 'closed' || job.status === 'cancelled');
  const query = useInfiniteQuery({
    queryKey,
    enabled: online || !access.refusal,
    initialPageParam: null as string | null,
    staleTime: 0,
    queryFn: async ({ client, pageParam, signal }): Promise<JobPage & { saved?: boolean }> => {
      if (online) {
        try {
          const startedAt = Date.now();
          const request = () => listJobs(api, { assigned: scope, cursor: pageParam, view: 'history' }, signal);
          const page = await (pageParam ? request() : access.read(signal, request));
          return saveJobPage(cache, client, { scope, history: true }, page, startedAt, signal);
        } catch (error) {
          if (!pageParam && !signal.aborted && recordUnavailable(error)) {
            // Drop the denied list and any preview before a later retry.
            client.setQueryData(queryKey, { pages: [], pageParams: [] });
            client.setQueriesData({ queryKey: [...queryKey, 'opening'] }, null);
          }
          if (pageParam || access.refusal || !isOffline(error)) throw error;
        }
      }
      // Include a just-accepted closure even if History has never been opened.
      return { items: await localHistory(), saved: true };
    },
    getNextPageParam: page => page.next_cursor || undefined,
  });
  const opening = useOpeningCopy(queryKey, query, async () => {
    const items = await localHistory();
    return items.length ? { pages: [{ items, saved: true }], pageParams: [null] } : null;
  }, online && !access.refusal);
  const pages = access.refusal ? undefined : query.data?.pages ?? opening?.pages;
  const visits = useMemo(() => distinctJobs(pages ?? []), [pages]);
  const retained = query.isRefetchError && retryableRead(query.error) && visits.length > 0;
  return { ...query, visits, refusal: access.refusal, saved: !online || !!pages?.[0]?.saved || retained, opening: !!opening || retained };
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
    queryFn: async ({ client, signal }: QueryFunctionContext) => {
      const job = await readVisit<JobDetail>(cache, client, ['job', id!], () => getJob(api, id!, signal), signal);
      if (!signal.aborted && !job._offline) refreshListedJobs(client, cache.userId, [job]);
      return job;
    },
  };
}

export function useJob(id: string | undefined) {
  const { cache } = useData();
  const options = jobQuery(useApi(), cache, id);
  const query = useQuery(options);
  const opening = useOpeningCopy(options.queryKey, query, () => cache.get<JobDetail>('cached_jobs', id!), !!id);
  const last = useLastVisit(query);
  return { ...query, data: last ?? opening };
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
  const queryKey = ['asset', id];
  const query = useQuery({
    queryKey, enabled: !!id,
    refetchOnReconnect: 'always',
    queryFn: ({ client, signal }) => readUnit(cache, client, id!, () => getAsset(api, id!, signal), signal),
  });
  const opening = useOpeningCopy(queryKey, query, () => cache.savedUnit(id!), !!id);
  const last = useLastVisit(query);
  return { ...query, data: last ?? opening };
}

export function useMergedJobs(server: Job[] | undefined, rows: OutboxRow[]): JobListItem[] {
  return useMemo(() => mergeJobs(server, rows), [server, rows]);
}

type ManualResult = ManualDownload | 'changed' | 'withdrawn' | null;

function manualQuery(api: ApiClient, cache: Cache, userId: string, model: string, id: string) {
  return {
    queryKey: ['library-download', userId, model],
    queryFn: ({ signal, client }: QueryFunctionContext) => cache.trackPageRefusals<ManualResult>(async refused => {
      const bundle = await prefetchLibrary(api, [id], signal);
      if (signal.aborted) return null;
      // The unit may have been corrected since this phone saved the job.
      if (bundle.equipment_model_id !== model) return 'changed';
      const pages = refused.size ? bundle.pages.filter(page => !refused.has(page.id)) : bundle.pages;
      const allowed = ({ page_id }: { page_id: string }) => !refused.has(page_id);
      const codes = refused.size ? bundle.fault_codes.filter(allowed) : bundle.fault_codes;
      const parts = refused.size ? bundle.parts.filter(allowed) : bundle.parts;
      const retired = await cache.putLibrary(userId, model, pages, codes, parts, bundle.pages.length);
      if (!retired) return null;
      deletePageImages(retired);
      for (const key of ['library-saved', 'library-offline', 'page-is-saved']) {
        void client.invalidateQueries({ queryKey: [key] });
      }
      try {
        const saved = await savePageImages(cache, pages, signal);
        // A page can also be removed while its scan is downloading.
        return refused.size && bundle.pages.some(page => refused.has(page.id)) ? 'withdrawn' : saved;
      } finally {
        // Scans finish after the searchable text, and can displace old scans.
        if (!signal.aborted) {
          void client.invalidateQueries({ queryKey: ['library-saved'] });
          void client.invalidateQueries({ queryKey: ['page-is-saved'] });
          void client.invalidateQueries({ queryKey: ['page'], predicate: query => query.queryKey[2] === false });
        }
      }
    }),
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
    queryFn: ({ client, signal }) => {
      // Listing the folder creates a native object for every scan. Share the
      // result within one check, until a download can add or evict files.
      let scans: ReadonlySet<string> | null | undefined;
      const listScans = () => {
        if (scans === undefined) scans = localPageImages();
        return scans;
      };
      return loadDayManuals(plan, signal,
        model => cache.recentLibrary(model, listScans),
        async (model, id) => {
          // A cache read can finish while WebKit is leaving this page but
          // still reports it as visible. Only a live page gets the next frame.
          if (Platform.OS === 'web') await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
          if (signal.aborted || !focusManager.isFocused()) return 'paused';
          scans = undefined;
          const result = await client.fetchQuery({ ...manualQuery(api, cache, user.id, model, id), staleTime: 0 });
          return result === 'saved';
        },
      );
    },
  });
}
