import { useInfiniteQuery, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { getAsset, getJob, listJobs, prefetchLibrary } from '@/api/endpoints';
import type { Asset, AssetDetail, Job, JobDetail, Page } from '@/api/schemas';
import { useApi, useSignedIn } from '@/auth/session';
import { cachedRead, pageImageBudgetBytes, type Cache } from '@/offline/cache';
import { deletePageImages, downloadPageImage, localPageImages } from '@/offline/pageImages';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { parseBody, type OutboxRow } from '@/offline/outbox';

import { distinctJobs } from './day';
import { pendingUnits, type PendingAsset } from './jobView';

export type JobListItem = Job & {
  local?: 'waiting' | 'rejected';
  pendingAsset?: PendingAsset;
  draftSite?: string;
  hasRepairDraft?: boolean;
  /** A cancellation or close-out saved on this phone, still waiting to send. */
  pending?: 'cancel' | 'close' | 'abandon';
};

export function useJobs(assigned: 'me' | 'anyone') {
  const api = useApi();
  const { cache } = useData();
  const query = useInfiniteQuery({
    queryKey: ['jobs', assigned],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const key = pageParam ? `jobs:${assigned}:${pageParam}` : `jobs:${assigned}`;
      return cachedRead(
        () => listJobs(api, assigned, pageParam),
        () => cache.getDoc<{ items: Job[]; next_cursor?: string | null }>(key),
        (page) => cache.putDoc(key, page),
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

export function useJob(id: string | undefined) {
  const api = useApi();
  const { cache } = useData();
  return useQuery({
    queryKey: ['job', id],
    enabled: !!id,
    queryFn: () =>
      cachedRead<JobDetail>(
        () => getJob(api, id!),
        () => cache.get<JobDetail>('cached_jobs', id!),
        (job) => cache.put('cached_jobs', job.id, job),
      ),
  });
}

/** Details for the jobs on screen: their units, and an offline copy of each. */
export function useJobDetails(ids: string[]) {
  const api = useApi();
  const { cache } = useData();
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: ['job', id],
      queryFn: () =>
        cachedRead<JobDetail>(
          () => getJob(api, id),
          () => cache.get<JobDetail>('cached_jobs', id),
          (job) => cache.put('cached_jobs', job.id, job),
        ),
      staleTime: 60_000,
    })),
  });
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
async function savePageImages(cache: Cache, pages: Page[]): Promise<void> {
  const available = localPageImages();
  const missing = new Set(await cache.pagesWithoutImages(pages.map((p) => p.id), uri => available.has(uri)));
  for (const page of pages) {
    if (!missing.has(page.id) || !page.image_url) {
      continue;
    }
    const saved = await downloadPageImage(page.id, page.image_url).catch(() => null);
    if (saved && !await cache.setPageImage(page.id, saved.uri, saved.bytes)) {
      deletePageImages([saved.uri]);
    }
  }
  deletePageImages(await cache.evictPageImages(pageImageBudgetBytes, new Set(pages.map((p) => p.id))));
}

/** Jobs created on this phone that the server has not confirmed yet. */
export function localJobs(rows: OutboxRow[]): JobListItem[] {
  return rows
    .filter((r) => r.method === 'POST' && r.path === '/v1/jobs')
    .map((r) => {
      const body = parseBody(r);
      return {
        id: String(body.id ?? r.resource_id),
        asset_id: (body.asset_id as string | undefined) ?? null,
        assigned_to: (body.assigned_to as string | undefined) ?? null,
        reported_fault: (body.reported_fault as string | undefined) ?? null,
        status: 'open' as const,
        opened_at: r.created_at,
        version: 1,
        local: r.status === 'needs_attention' ? ('rejected' as const) : ('waiting' as const),
      };
    });
}

/** Unsent jobs first, then the server's, with queued endings laid over them. */
export function mergeJobs(server: Job[] | undefined, rows: OutboxRow[]): JobListItem[] {
  const known = new Set((server ?? []).map((j) => j.id));
  const units = pendingUnits(rows);
  const pending = new Map<string, 'cancel' | 'close'>();
  for (const row of rows) {
    const ending = /^\/v1\/jobs\/([^/]+)\/(cancel|close)$/.exec(row.path);
    if (row.method === 'POST' && ending && row.status !== 'needs_attention') {
      pending.set(ending[1] ?? '', ending[2] as 'cancel' | 'close');
    }
  }
  return [...localJobs(rows).filter((j) => !known.has(j.id)), ...(server ?? [])]
    .map(j => {
      const selection = units.get(j.id);
      const job = selection && selection.id !== j.asset_id ? { ...j, pendingAsset: selection } : j;
      return pending.has(j.id) ? { ...job, pending: pending.get(j.id) } : job;
    });
}

export function useMergedJobs(server: Job[] | undefined, rows: OutboxRow[]): JobListItem[] {
  return useMemo(() => mergeJobs(server, rows), [server, rows]);
}

// The bundle has no per-page model IDs. Use one representative asset per
// model and share the request between Day and the unit's manual screen.
export function useLibraryPrefetch(assets: (Asset | null | undefined)[]) {
  const { user } = useSignedIn();
  const api = useApi();
  const { cache } = useData();
  const online = useOnline();
  const client = useQueryClient();
  const models = new Map<string, string>();
  for (const asset of assets) {
    if (asset?.equipment_model_id && asset.has_manuals && !models.has(asset.equipment_model_id)) {
      models.set(asset.equipment_model_id, asset.id);
    }
  }
  return useQueries({
    queries: [...models].map(([model, id]) => ({
      queryKey: ['library-download', user.id, model],
      enabled: online,
      staleTime: 5 * 60_000,
      queryFn: async (): Promise<'changed' | 'saved' | null> => {
        const bundle = await prefetchLibrary(api, [id]);
        // The unit may have been corrected since this phone saved the job.
        if (bundle.equipment_model_id !== model) return 'changed';
        const retired = await cache.putLibrary(user.id, model, bundle.pages, bundle.fault_codes);
        if (!retired) return null;
        deletePageImages(retired);
        for (const key of ['library-saved', 'library-offline', 'page-is-saved']) {
          void client.invalidateQueries({ queryKey: [key] });
        }
        await savePageImages(cache, bundle.pages);
        return 'saved';
      },
    })),
  });
}
