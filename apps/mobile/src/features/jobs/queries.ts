import { useQueries, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';

import { getAsset, getJob, listJobs, prefetchLibrary } from '@/api/endpoints';
import type { AssetDetail, Job, JobDetail } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { cachedRead } from '@/offline/cache';
import { useData, useSyncState } from '@/offline/DataProvider';
import { parseBody, type OutboxRow } from '@/offline/outbox';

export type JobListItem = Job & { local?: 'waiting' | 'rejected' };

export function useJobs(assigned: 'me' | 'anyone') {
  const api = useApi();
  const { cache } = useData();
  return useQuery({
    queryKey: ['jobs', assigned],
    queryFn: () =>
      cachedRead(
        () => listJobs(api, assigned),
        () => cache.getDoc<{ items: Job[] }>(`jobs:${assigned}`),
        (page) => cache.putDoc(`jobs:${assigned}`, page),
      ),
  });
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
        () => cache.get<AssetDetail>('cached_assets', id!),
        (asset) => cache.put('cached_assets', asset.id, asset),
      ),
  });
}

/** Outbox rows, refreshed whenever the sync state changes. */
export function useOutbox(): OutboxRow[] {
  const { outbox } = useData();
  const sync = useSyncState();
  const [rows, setRows] = useState<OutboxRow[]>([]);
  useEffect(() => {
    let cancelled = false;
    outbox
      .all()
      .then((all) => {
        if (!cancelled) {
          setRows(all);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [outbox, sync.pending, sync.needsAttention, sync.phase, sync.lastSyncedAt]);
  return rows;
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

export function useMergedJobs(server: Job[] | undefined, rows: OutboxRow[]): JobListItem[] {
  return useMemo(() => {
    const known = new Set((server ?? []).map((j) => j.id));
    return [...localJobs(rows).filter((j) => !known.has(j.id)), ...(server ?? [])];
  }, [server, rows]);
}

/**
 * Saves manual pages and fault codes for the units on today's jobs, so the
 * library works on a roof with no signal. Runs once per set of units.
 */
export function useLibraryPrefetch(details: (JobDetail | undefined)[]) {
  const api = useApi();
  const { cache } = useData();
  const done = useRef(new Set<string>());
  const assets = details
    .map((d) => d?.asset)
    .filter((a): a is NonNullable<JobDetail['asset']> => !!a && !!a.equipment_model_id && a.has_manuals);
  const key = assets
    .map((a) => a.id)
    .sort()
    .join(',');
  useEffect(() => {
    const fresh = assets.filter((a) => !done.current.has(a.id)).slice(0, 50);
    if (fresh.length === 0) {
      return;
    }
    fresh.forEach((a) => done.current.add(a.id));
    // The bundle does not say which model a page belongs to, so ask per model.
    const byModel = new Map<string, string[]>();
    for (const a of fresh) {
      byModel.set(a.equipment_model_id!, [...(byModel.get(a.equipment_model_id!) ?? []), a.id]);
    }
    for (const [model, ids] of byModel) {
      prefetchLibrary(api, ids)
        .then((bundle) => cache.putLibrary(model, bundle.pages, bundle.fault_codes))
        .catch(() => ids.forEach((id) => done.current.delete(id)));
    }
    // `key` captures the asset set; `assets` is rebuilt each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, api, cache]);
}
