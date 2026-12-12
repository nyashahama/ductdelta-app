import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { ApiError, NetworkError } from '@/api/errors';
import { Cache, cacheOwnerKey, type JobPage } from '@/offline/cache';
import { prepare } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { useJob, useJobDetails, useJobs } from './queries';

const mockPage = jest.fn();
const mockVisit = jest.fn();
let mockCache: Cache;
jest.mock('@/api/endpoints', () => ({
  listJobs: () => mockPage(), getJob: () => mockVisit(),
}));
jest.mock('@/auth/session', () => ({
  useApi: () => ({}), useSignedIn: () => ({ user: { id: 'tech' } }),
}));
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ cache: mockCache }) }));
jest.mock('@/offline/pageImages', () => ({}));
jest.mock('@/offline/network', () => ({ useOnline: () => true }));

const job = {
  id: 'j', status: 'open' as const, assigned_to: 'tech', version: 1,
  opened_at: '2026-11-30T10:00:00Z', fix_record_ids: [], reported_fault: 'No air',
};

async function setup() {
  mockPage.mockReset();
  mockVisit.mockReset();
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta(cacheOwnerKey, 'tech');
  await mockCache.putJobPage('jobs:me', { items: [job] }, Date.now(), new AbortController().signal);
  const client = new QueryClient({ defaultOptions: { queries: {
    networkMode: 'always', staleTime: 20_000, gcTime: Infinity, retry: false,
  } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, wrapper };
}

it('keeps the newer visit visible when a late list arrives after closing a saved job', async () => {
  const { client, wrapper } = await setup();
  let release!: (page: JobPage) => void;
  mockPage.mockReturnValueOnce(new Promise<JobPage>(resolve => { release = resolve; }));
  const { result } = await renderHook(() => useJobs('me'), { wrapper });
  await waitFor(() => expect(result.current.data?._offline).toBeTruthy(), { timeout: 2500 });
  expect(result.current.data?.items).toEqual([job]);
  expect(result.current.isFetching).toBe(true);
  const closed = { ...job, status: 'closed' as const, version: 2, fix_record_id: 'fix', fix_record_ids: ['fix'] };
  await mockCache.put('cached_jobs', job.id, closed);
  client.setQueryData(['job', job.id], closed);
  await act(async () => { release({ items: [job] }); });
  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(result.current.data?.items).toEqual([closed]);
  expect(result.current.data?._offline).toBeUndefined();
});

it('replaces the saved workday with the live list, including removals', async () => {
  const { wrapper } = await setup();
  let release!: (page: JobPage) => void;
  mockPage.mockReturnValueOnce(new Promise<JobPage>(resolve => { release = resolve; }));
  const { result } = await renderHook(() => useJobs('me'), { wrapper });
  await waitFor(() => expect(result.current.data?.items).toEqual([job]), { timeout: 2500 });
  await act(async () => { release({ items: [] }); });
  await waitFor(() => expect(result.current.data?.items).toEqual([]));
  expect(result.current.data?._offline).toBeUndefined();
});

it('withdraws a saved visit as soon as the live read denies access', async () => {
  const { wrapper } = await setup();
  let deny!: (error: Error) => void;
  mockVisit.mockReturnValueOnce(new Promise((_, reject) => { deny = reject; }));
  const { result } = await renderHook(() => useJob(job.id), { wrapper });
  await waitFor(() => expect(result.current.data?._offline).toBeTruthy(), { timeout: 2500 });
  await act(async () => { deny(new ApiError(403, null)); });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  expect(await mockCache.get('cached_jobs', job.id)).toBeNull();
  let finish!: () => void;
  mockVisit.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(job); }));
  await act(async () => { void result.current.refetch(); });
  await waitFor(() => expect(result.current.isFetching).toBe(true));
  expect(result.current.data).toBeUndefined();
  await act(async () => { finish(); });
  await waitFor(() => expect(result.current.data).toEqual(job));
});

it('keeps saved work readable through a temporary service outage and clears it after a refusal', async () => {
  const { wrapper } = await setup();
  const down = new ApiError(503, null);
  mockPage.mockRejectedValueOnce(down).mockRejectedValue(new ApiError(403, null));
  mockVisit.mockRejectedValueOnce(down).mockRejectedValue(new ApiError(403, null));
  const { result } = await renderHook(() => ({ day: useJobs('me'), visit: useJob(job.id) }), { wrapper });
  await waitFor(() => expect(result.current.day.data?._offline).toBeTruthy(), { timeout: 2500 });
  expect(result.current.day.data?.items).toEqual([job]);
  await waitFor(() => expect(result.current.visit.data?._offline).toBeTruthy());
  await act(async () => { await Promise.all([result.current.day.refetch(), result.current.visit.refetch()]); });
  await waitFor(() => expect(result.current.day.data).toBeUndefined());
  expect(result.current.visit.data).toBeUndefined();
});

it('keeps a refused workday hidden on retry, including a later offline launch', async () => {
  const { wrapper } = await setup();
  const saved = { items: [job] };
  const signal = new AbortController().signal;
  await mockCache.putJobPage('jobs:me:next', saved, Date.now(), signal);
  await mockCache.putJobPage('jobs:anyone', saved, Date.now(), signal);
  mockPage.mockResolvedValueOnce(saved).mockRejectedValueOnce(new ApiError(403, { code: 'forbidden' }))
    .mockRejectedValue(new NetworkError('no signal'));
  const { result } = await renderHook(() => useJobs('me'), { wrapper });
  await waitFor(() => expect(result.current.data?.items).toEqual([job]));
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.data).toBeUndefined());
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.error).toBeInstanceOf(NetworkError));
  expect(result.current.data).toBeUndefined();
  expect(await mockCache.savedJobPage('jobs:me')).toBeNull();
  expect(await mockCache.savedJobPage('jobs:me:next')).toBeNull();
  expect(await mockCache.savedJobPage('jobs:anyone')).toMatchObject(saved);
});

it('gets a changed assignment on reconnect even when the jobs list is recent and there is nothing to send', async () => {
  const { wrapper } = await setup();
  const reassigned = { ...job, id: 'dispatch', reported_fault: 'Urgent call' };
  mockPage.mockResolvedValueOnce({ items: [job] }).mockResolvedValue({ items: [reassigned] });
  const { result } = await renderHook(() => {
    const day = useJobs('me');
    useJobDetails(day.data?.items ?? []);
    return day;
  }, { wrapper });
  await waitFor(() => expect(result.current.data?.items).toEqual([job]));
  await act(async () => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });
  await waitFor(() => expect(result.current.data?.items).toEqual([reassigned]));
  expect(mockPage).toHaveBeenCalledTimes(2);
  expect(mockVisit).not.toHaveBeenCalled();
});
