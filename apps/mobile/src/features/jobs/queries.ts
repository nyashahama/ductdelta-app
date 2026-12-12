import { useInfiniteQuery, useQueries, useQuery, useQueryClient, type QueryFunctionContext } from '@tanstack/react-query';
import { useMemo } from 'react';

import type { ApiClient } from '@/api/client';
import { getAsset, getJob, listJobs, prefetchLibrary } from '@/api/endpoints';
import type { Asset, AssetDetail, Job, JobDetail, Page } from '@/api/schemas';
import { isOffline } from '@/api/errors';
import { useApi, useSignedIn } from '@/auth/session';
import { cachedRead, pageImageBudgetBytes, type Cache, type JobPage } from '@/offline/cache';
import { deletePageImages, downloadPageImage, localPageImages } from '@/offline/pageImages';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import type { OutboxRow } from '@/offline/outbox';
import { readVisit } from '@/offline/visitRead';

import { distinctJobs } from './day';
import { saveJobPage } from './jobPage';
import { savedVisits, type Scope } from './jobSearch';
import { dayManuals, loadDayManuals } from './manualDownloads';
import { mergeJobs, type JobListItem } from './queuedJobs';

export function useJobs(assigned: 'me' | 'anyone') {
  const api = useApi();
  const { cache } = useData();
  const client = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: ['jobs', assigned],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const startedAt = Date.now();
      const key = pageParam ? `jobs:${assigned}:${pageParam}` : `jobs:${assigned}`;
      return cachedRead(
        () => listJobs(api, { assigned, cursor: pageParam, view: 'day' }, signal),
        () => cache.savedJobPage(key),
        (page) => saveJobPage(cache, client, key, page, startedAt, signal),
      );
    },
    getNextPageParam: page => page.next_cursor || undefined,
  });
  const pages = query.data?.pages;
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
          await saveJobPage(cache, client, null, page, startedAt, signal).catch(() => undefined);
          return page;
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
    queryFn: ({ client, signal }: QueryFunctionContext) =>
      readVisit<JobDetail>(cache, client, ['job', id!], () => getJob(api, id!, signal), signal),
  };
}

export function useJob(id: string | undefined) {
  return useQuery(jobQuery(useApi(), useData().cache, id));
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

/**
 * Downloads page images while their signed URLs are fresh, then trims the
 * oldest images beyond the budget, keeping this bundle's pages.
 */
async function savePageImages(cache: Cache, pages: Page[], signal: AbortSignal): Promise<boolean> {
  const available = localPageImages();
  if (!available) return true;
  const missing = new Set(await cache.pagesWithoutImages(pages.map((p) => p.id), uri => available.has(uri)));
  for (const page of pages) {
    if (signal.aborted) return false;
    if (!missing.has(page.id) || !page.image_url) {
      continue;
    }
    const saved = await downloadPageImage(page.id, page.image_url, signal).catch(() => null);
    if (saved && await cache.setPageImage(page.id, saved.uri, saved.bytes)) {
      missing.delete(page.id);
    } else if (saved) {
      deletePageImages([saved.uri]);
    }
  }
  deletePageImages(await cache.evictPageImages(pageImageBudgetBytes, new Set(pages.map((p) => p.id))));
  return !missing.size;
}

export function useMergedJobs(server: Job[] | undefined, rows: OutboxRow[]): JobListItem[] {
  return useMemo(() => mergeJobs(server, rows), [server, rows]);
}

function manualQuery(api: ApiClient, cache: Cache, userId: string, model: string, id: string) {
  return {
    queryKey: ['library-download', userId, model],
    queryFn: async ({ signal, client }: QueryFunctionContext): Promise<'changed' | 'saved' | 'partial' | null> => {
      const bundle = await prefetchLibrary(api, [id], signal);
      // The unit may have been corrected since this phone saved the job.
      if (bundle.equipment_model_id !== model) return 'changed';
      const retired = await cache.putLibrary(userId, model, bundle.pages, bundle.fault_codes);
      if (!retired) return null;
      deletePageImages(retired);
      for (const key of ['library-saved', 'library-offline', 'page-is-saved']) {
        void client.invalidateQueries({ queryKey: [key] });
      }
      return await savePageImages(cache, bundle.pages, signal) ? 'saved' : 'partial';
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
