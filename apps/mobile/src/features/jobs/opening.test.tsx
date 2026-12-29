import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { ApiError, ContractError, NetworkError } from '@/api/errors';
import { useFixRecord } from '@/features/fix/useFixRecord';
import { useSessionQuery } from '@/features/session/useSessionLive';
import { Cache, cacheOwnerKey, type JobPage } from '@/offline/cache';
import { prepare } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { useWorkday, WorkdayProvider } from './Workday';
import { useAsset, useDayManuals, useJob, useJobDetails, useJobs, useLibraryPrefetch, usePastVisits } from './queries';

const mockScans = jest.fn();
const mockOutbox = { all: jest.fn() };
const mockPrefetch = jest.fn();
const mockUnit = jest.fn();
const mockPage = jest.fn();
const mockVisit = jest.fn();
const mockSession = jest.fn();
const mockReport = jest.fn();
let mockCache: Cache;
let mockOnline = true;
let mockStore: Awaited<ReturnType<typeof prepare>>;
const mockPush = jest.fn();
jest.mock('expo-router', () => ({ router: { push: (path: unknown) => mockPush(path) }, useIsFocused: () => true, useFocusEffect: () => undefined }));
jest.mock('@/api/endpoints', () => ({
  getAsset: () => mockUnit(), prefetchLibrary: () => mockPrefetch(), listJobs: () => mockPage(), getJob: () => mockVisit(),
  getSession: () => mockSession(), getFixRecord: () => mockReport(),
}));
jest.mock('@/auth/session', () => ({
  useApi: () => ({}), useSignedIn: () => ({ user: { id: 'tech', role: 'tech' } }),
}));
jest.mock('@/offline/DataProvider', () => ({
  useData: () => ({ cache: mockCache, store: mockStore, outbox: mockOutbox }),
  useSyncState: () => ({ pending: 0, needsAttention: 0 }),
}));
jest.mock('@/offline/pageImages', () => ({ localPageImages: () => mockScans(), deletePageImages: () => undefined }));
jest.mock('@/offline/network', () => ({ useOnline: () => mockOnline }));

const job = {
  id: 'j', status: 'open' as const, assigned_to: 'tech', version: 1,
  opened_at: '2026-11-30T10:00:00Z', fix_record_ids: [], reported_fault: 'No air',
};

async function setup() {
  mockOnline = true;
  mockOutbox.all.mockReset();
  mockScans.mockReset();
  mockPrefetch.mockReset();
  mockUnit.mockReset();
  mockPage.mockReset();
  mockVisit.mockReset();
  mockSession.mockReset();
  mockReport.mockReset();
  mockStore = await prepare(nodeDatabase());
  mockCache = new Cache(mockStore, 'tech');
  await mockCache.putMeta(cacheOwnerKey, 'tech');
  await mockCache.putJobPage('jobs:me', { items: [job] }, Date.now(), new AbortController().signal);
  const client = new QueryClient({ defaultOptions: { queries: {
    networkMode: 'always', staleTime: 20_000, gcTime: Infinity, retry: false,
  } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, wrapper };
}

it('opens the refused repair from the active visit shortcut before offering a new report', async () => {
  const { wrapper: Queries, client } = await setup();
  const session = { id: 's', job_id: job.id, status: 'concluded', step_count: 1, created_at: job.opened_at };
  const active = { ...job, status: 'in_progress', session };
  mockPage.mockResolvedValue({ items: [active] });
  client.setQueryData(['session', 's'], { ...session, events: [] });
  mockOutbox.all.mockResolvedValue([{
    id: 'saved', idempotency_key: 'saved', resource_id: 's', method: 'POST', path: '/v1/sessions/s/close',
    status: 'needs_attention', last_status_code: 422, last_error: 'validation: Check the result.',
    body_json: JSON.stringify({ fix_record: {
      id: 'fix', root_cause: 'Loose grille', action: 'Secured grille', service_result: 'restored',
      notes: 'Verification: Test failed.', accepted_brain_conclusion: true, fault_codes: [], parts_used: [], refrigerant: [],
    } }),
  }]);
  const wrapper = ({ children }: { children: ReactNode }) => <Queries><WorkdayProvider>{children}</WorkdayProvider></Queries>;
  const { result } = await renderHook(useWorkday, { wrapper });
  await waitFor(() => expect(result.current.target?.id).toBe('s'));
  expect(result.current.review).toBe('Open unsent report');
  result.current.resume();
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/sync/attention', params: { change: 'saved' } });
});

it('takes cancelled calls off Day and updates its offline copy when History gets the newer version', async () => {
  const { wrapper: Queries, client } = await setup();
  mockOutbox.all.mockResolvedValue([]);
  const cancelled = { ...job, version: 2, status: 'cancelled' as const, closed_at: new Date().toISOString() };
  mockPage.mockResolvedValueOnce({ items: [job] }).mockResolvedValue({ items: [cancelled] });
  const dayView = ({ children }: { children: ReactNode }) => <Queries><WorkdayProvider>{children}</WorkdayProvider></Queries>;
  const day = await renderHook(useWorkday, { wrapper: dayView });
  await waitFor(() => expect(day.result.current.upcoming.map(j => j.id)).toEqual(['j']));
  const search = ['job-search', 'tech', 'me', 'no air'];
  const saved = ['saved-visits', 'tech', 'me'];
  client.setQueryData(search, { pages: [{ items: [job] }], pageParams: [null] });
  client.setQueryData(saved, [job]);
  const original = client.getQueryState(search)?.dataUpdatedAt;
  const past = await renderHook(() => usePastVisits('me'), { wrapper: Queries });
  await waitFor(() => expect(past.result.current.visits).toEqual([cancelled]));
  expect(day.result.current.upcoming).toEqual([]);
  expect(day.result.current.history).toEqual([cancelled]);
  expect(client.getQueryData(search)).toMatchObject({ pages: [{ items: [cancelled] }] });
  expect(client.getQueryState(search)?.dataUpdatedAt).toBe(original);
  expect(client.getQueryData(saved)).toEqual([cancelled]);
  expect(mockPage).toHaveBeenCalledTimes(2);
  expect((await mockCache.savedJobPage('jobs:me'))?.items).toEqual([cancelled]);
});

it('keeps a reassignment from a newer team list out of personal job lists and the offline copy', async () => {
  const { wrapper, client } = await setup();
  mockPage.mockResolvedValue({ items: [job] });
  const mine = await renderHook(() => useJobs('me'), { wrapper });
  await waitFor(() => expect(mine.result.current.data?.items).toEqual([job]));
  const other = { ...job, version: 3, assigned_to: 'new-tech' };
  client.setQueryData(['job-search', 'tech', 'me', 'no air'], { pages: [{ items: [job] }], pageParams: [null] });
  client.setQueryData(['saved-visits', 'tech', 'me'], [job]);
  mockPage.mockResolvedValue({ items: [other] });
  const team = await renderHook(() => useJobs('anyone'), { wrapper });
  await waitFor(() => expect(team.result.current.data?.items).toEqual([other]));
  expect(mine.result.current.data?.items).toEqual([]);
  expect(client.getQueryData(['job-search', 'tech', 'me', 'no air'])).toMatchObject({ pages: [{ items: [] }] });
  expect(client.getQueryData(['saved-visits', 'tech', 'me'])).toEqual([]);
  expect((await mockCache.savedJobPage('jobs:me'))?.items).toEqual([]);
  expect((await mockCache.savedJobPage('jobs:anyone'))?.items).toEqual([other]);
});

it('removes a reopened visit from History and an old search when the job detail changes', async () => {
  const { wrapper, client } = await setup();
  const cancelled = { ...job, version: 2, status: 'cancelled' as const, closed_at: '2026-11-30T10:01:00Z' };
  mockPage.mockResolvedValue({ items: [cancelled] });
  const past = await renderHook(() => usePastVisits('me'), { wrapper });
  await waitFor(() => expect(past.result.current.visits).toEqual([cancelled]));
  client.setQueryData(['job-search', 'tech', 'me', 'no air'], { pages: [{ items: [cancelled] }], pageParams: [null] });
  const opened = { ...job, reported_fault: 'New call', version: 3 };
  mockVisit.mockResolvedValue(opened);
  const visit = await renderHook(() => useJob(job.id), { wrapper });
  await act(async () => { await visit.result.current.refetch(); });
  await waitFor(() => expect(visit.result.current.data).toEqual(opened));
  expect(client.getQueryData(['jobs', 'me', 'history', 'tech', true])).toMatchObject({ pages: [{ items: [] }] });
  await waitFor(() => expect(past.result.current.visits).toEqual([]));
  expect(client.getQueryData(['job-search', 'tech', 'me', 'no air'])).toMatchObject({ pages: [{ items: [] }] });
  expect(mockPage).toHaveBeenCalledTimes(1);
});

it('waits for saved changes before choosing between a current visit and an earlier report', async () => {
  const { wrapper: Queries } = await setup();
  const now = new Date().toISOString();
  const earlier = { ...job, id: 'earlier', status: 'closed', closed_at: now, fix_record_id: 'report', fix_record_ids: ['report'] };
  const active = { ...job, status: 'in_progress', session: { id: 'session', job_id: 'j', status: 'active', created_at: now } };
  mockPage.mockResolvedValue({ items: [active, earlier] });
  let fail!: () => void;
  mockOutbox.all.mockReturnValueOnce(new Promise((_, reject) => { fail = () => reject(new Error('busy')); }))
    .mockResolvedValueOnce([]);
  const wrapper = ({ children }: { children: ReactNode }) => <Queries><WorkdayProvider>{children}</WorkdayProvider></Queries>;
  const { result } = await renderHook(useWorkday, { wrapper });
  await waitFor(() => expect(result.current.history[0]?.id).toBe('earlier'));
  expect(result.current.target).toBeFalsy();
  await act(async () => { fail(); });
  await waitFor(() => expect(result.current.failed).toBe(true));
  expect(result.current.target).toBeFalsy();
  await act(async () => { result.current.retry(); });
  await waitFor(() => expect(result.current.target).toEqual({ kind: 'session', id: 'session' }));
  mockPage.mockResolvedValue({ items: [earlier] });
  await act(async () => { await result.current.jobs.refetch(); });
  await waitFor(() => expect(result.current.target).toEqual({ kind: 'report', id: 'report' }));
});

it.each([1, 2])('pauses the list during a cache check and resumes all models on return (%i total)', async count => {
  const { client, wrapper } = await setup();
  const assets = Array.from({ length: count }, (_, i) => ({
    id: 'unit-' + i, equipment_model_id: 'model-' + i, has_manuals: true, site_id: 'site',
    version: 1, manufacturer_text: 'Example', model_text: 'F12',
  }));
  let finish!: (saved: boolean) => void;
  const checked = jest.spyOn(mockCache, 'recentLibrary')
    .mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
  for (const asset of assets) {
    mockPrefetch.mockResolvedValueOnce({ equipment_model_id: asset.equipment_model_id, pages: [], fault_codes: [] });
  }
  try {
    await renderHook(() => useDayManuals(assets), { wrapper });
    await waitFor(() => expect(checked).toHaveBeenCalledTimes(1));
    await act(async () => {
      focusManager.setFocused(false);
      finish(false);
    });
    await waitFor(() => expect(client.isFetching()).toBe(0), { timeout: 500 });
    expect(mockPrefetch).not.toHaveBeenCalled();
    expect(client.getQueriesData({ queryKey: ['day-manuals'] })[0]?.[1]).toBe(false);
    await act(async () => { focusManager.setFocused(true); });
    await waitFor(() => expect(mockPrefetch).toHaveBeenCalledTimes(count), { timeout: 3000 });
    await waitFor(() => expect(client.isFetching()).toBe(0));
  } finally {
    checked.mockRestore();
    focusManager.setFocused(undefined);
  }
});

it('leaves a withdrawn page out of an older manual download, then permits a fresh copy', async () => {
  const { wrapper } = await setup();
  const unit = {
    id: 'unit', equipment_model_id: 'model', has_manuals: true, site_id: 'site',
    version: 1, manufacturer_text: 'Test', model_text: 'F12',
  };
  const page = {
    id: 'page', document_id: 'book', document_title: 'Unit manual', number: 1, kind: 'wiring' as const,
    text: 'Withdrawn page', warnings: [], image_url: 'https://example.test/1',
  };
  const citation = { page_id: 'page', document_id: 'book', document_title: 'Unit manual', page_number: 1 };
  const manual = {
    equipment_model_id: 'model', pages: [page, { ...page, id: 'another', number: 2, text: 'Other page' }],
    fault_codes: [{ ...citation, id: 'fault', code: 'E7', meaning: 'Fan stopped', probable_causes: [] }],
    parts: [{ ...citation, id: 'part', part_number: 'F-123', description: 'Fan' }],
  };
  let send!: () => void;
  mockScans.mockReturnValue(null);
  mockPrefetch.mockImplementationOnce(() => new Promise(resolve => { send = () => resolve(manual); }));
  const { result } = await renderHook(() => useLibraryPrefetch([unit]), { wrapper });
  await waitFor(() => expect(mockPrefetch).toHaveBeenCalledTimes(1));
  await mockCache.forgetPage('page');
  await act(async () => { send(); });
  await waitFor(() => expect(result.current[0]?.data).toBe('withdrawn'));
  expect(await mockCache.page('page')).toBeNull();
  expect(await mockCache.savedFaultCodes('model')).toEqual([]);
  expect((await mockCache.searchOffline('F-123')).parts).toEqual([]);
  expect(await mockCache.page('another')).toMatchObject({ text: 'Other page' });
  expect(await mockCache.recentLibrary('model', () => null)).toBe(false);

  mockPrefetch.mockResolvedValueOnce(manual);
  await act(async () => { await result.current[0]!.refetch(); });
  await waitFor(() => expect(result.current[0]?.data).toBe('saved'));
  expect(await mockCache.page('page')).toMatchObject({ number: 1 });
  expect(await mockCache.savedFaultCodes('model')).toHaveLength(1);
  expect((await mockCache.searchOffline('F-123')).parts).toHaveLength(1);
  expect(await mockCache.recentLibrary('model', () => null)).toBe(true);
});

it('checks a full day of intact manuals with one listing of the page folder', async () => {
  const { client, wrapper } = await setup();
  const assets = Array.from({ length: 25 }, (_, n) => ({
    id: 'unit-' + n, equipment_model_id: 'model-' + n, has_manuals: true, site_id: 'site',
    version: 1, manufacturer_text: 'Test', model_text: String(n),
  }));
  const scans = new Set(Array.from({ length: 1446 }, (_, i) => 'file:///scan-' + i));
  mockScans.mockReturnValue(scans);
  for (const [i, asset] of assets.entries()) {
    const page = { id: 'p' + i, document_id: 'doc' + i, number: 1, kind: 'wiring' as const,
      document_title: 'Wiring', text: 'Diagram', warnings: [], image_url: 'https://example.test/1' };
    await mockCache.putLibrary('tech', asset.equipment_model_id, [page], []);
    await mockCache.setPageImage(page.id, 'file:///scan-' + i, 100);
  }
  await renderHook(() => useDayManuals(assets), { wrapper });
  await waitFor(() => expect(client.getQueriesData({ queryKey: ['day-manuals'] })[0]?.[1]).toBe(true));
  expect(mockPrefetch).not.toHaveBeenCalled();
  expect(mockScans).toHaveBeenCalledTimes(1);
});

it('checks files again after a download and skips listing files for an uncached model', async () => {
  const { client, wrapper } = await setup();
  const page = { id: 'one', document_id: 'doc', number: 1, kind: 'wiring' as const,
    document_title: 'Wiring', text: 'Diagram', warnings: [], image_url: 'https://example.test/1' };
  const assets = ['first', 'new', 'last'].map(id => ({
    id, equipment_model_id: id, has_manuals: true, site_id: 'site',
    version: 1, manufacturer_text: 'Test', model_text: id,
  }));
  for (const id of ['first', 'last']) {
    await mockCache.putLibrary('tech', id, [{ ...page, id, document_id: id }], []);
    await mockCache.setPageImage(id, 'file:///' + id, 100);
  }
  let available = new Set(['file:///first', 'file:///last']);
  mockScans.mockImplementation(() => available);
  mockPrefetch.mockImplementation(async () => {
    // The OS reclaims a cached file while the second unit is downloading.
    available = new Set(['file:///first']);
    throw new Error('Connection interrupted');
  });
  await renderHook(() => useDayManuals(assets), { wrapper });
  await waitFor(() => expect(client.getQueriesData({ queryKey: ['day-manuals'] })[0]?.[1]).toBe(false), { timeout: 3000 });
  expect(mockPrefetch).toHaveBeenCalledTimes(2);
  expect(mockScans).toHaveBeenCalledTimes(2);
});

it('leaves a reassigned job off a personal page that was still in flight during an update', async () => {
  const { wrapper } = await setup();
  let release!: (page: JobPage) => void;
  mockPage.mockReturnValueOnce(new Promise<JobPage>(resolve => { release = resolve; }));
  const mine = await renderHook(() => useJobs('me'), { wrapper });
  await waitFor(() => expect(mine.result.current.isFetching).toBe(true));
  const changed = { ...job, assigned_to: 'someone-else', version: 2 };
  mockPage.mockResolvedValue({ items: [changed] });
  const team = await renderHook(() => useJobs('anyone'), { wrapper });
  await waitFor(() => expect(team.result.current.data?.items).toEqual([changed]));
  await act(async () => { release({ items: [job], next_cursor: 'second' }); });
  await waitFor(() => expect(mine.result.current.isFetching).toBe(false));
  expect(mine.result.current.hasNextPage).toBe(true);
  expect(mine.result.current.data?.items).toEqual([]);
  expect((await mockCache.savedJobPage('jobs:me'))?.items).toEqual([]);
  expect(team.result.current.data?.items).toEqual([changed]);
});

it('keeps reopened work out of a late History result while retaining it on Day', async () => {
  const { wrapper } = await setup();
  let release!: (page: JobPage) => void;
  const cancelled = { ...job, status: 'cancelled' as const, closed_at: job.opened_at };
  mockPage.mockReturnValueOnce(new Promise<JobPage>(resolve => { release = resolve; }));
  const past = await renderHook(() => usePastVisits('me'), { wrapper });
  await waitFor(() => expect(past.result.current.isFetching).toBe(true));
  const current = { ...job, version: 2 };
  mockPage.mockResolvedValue({ items: [current] });
  const day = await renderHook(() => useJobs('me'), { wrapper });
  await waitFor(() => expect(day.result.current.data?.items).toEqual([current]));
  await act(async () => { release({ items: [cancelled] }); });
  await waitFor(() => expect(past.result.current.isFetching).toBe(false));
  expect(past.result.current.visits).toEqual([]);
  expect(day.result.current.data?.items).toEqual([current]);
});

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

const unit = {
  id: 'u', site_id: 'site', site_name: 'Depot', manufacturer_text: 'Test', model_text: 'WT',
  version: 1, serial: 'WA-51', has_manuals: false, history: [],
};

const historyEntry = {
  job_id: 'recent', opened_at: job.opened_at, job_version: 1, status: 'open' as const,
  reported_fault: 'Fan noise', can_open_job: true,
};
const cancelledCall = {
  ...job, id: 'recent', status: 'cancelled' as const, asset_id: unit.id, asset: unit, version: 2,
  closed_at: '2026-11-30T10:15:00Z', reported_fault: 'Rattle',
};

it('shows newly linked visits in an older empty download in newest-first order', async () => {
  const { wrapper, client } = await setup();
  mockUnit.mockResolvedValue(unit);
  const screen = await renderHook(() => useAsset(unit.id), { wrapper });
  await waitFor(() => expect(screen.result.current.data?.history).toEqual([]));
  const newer = { ...cancelledCall, id: 'newer', opened_at: '2026-11-30T10:01:00Z' };
  mockPage.mockResolvedValue({ items: [cancelledCall, newer, { ...newer, id: 'elsewhere', asset_id: 'other' }] });
  const past = await renderHook(() => usePastVisits('me'), { wrapper });
  await waitFor(() => expect(past.result.current.visits).toHaveLength(3));
  const expected = [
    { job_id: 'newer', can_open_job: true, status: 'cancelled' },
    { job_id: 'recent', job_version: 2, reported_fault: 'Rattle' },
  ];
  await waitFor(() => expect(screen.result.current.data?.history).toMatchObject(expected));
  expect((await new Cache(mockStore, 'tech').savedUnit(unit.id))?.history).toMatchObject(expected);
  // A subsequent authoritative download can remove all the entries again.
  await act(async () => { await screen.result.current.refetch(); });
  expect(mockUnit).toHaveBeenCalledTimes(2);
  expect(client.getQueryData(['asset', unit.id])).toMatchObject({ history: [] });
  await waitFor(() => expect(screen.result.current.data?.history).toEqual([]));
  expect((await mockCache.savedUnit(unit.id))?.history).toEqual([]);
});

it('carries a cancellation from History to a previously opened unit and its saved copy', async () => {
  const { client, wrapper } = await setup();
  mockUnit.mockResolvedValue({ ...unit, history: [historyEntry] });
  const screen = await renderHook(() => useAsset(unit.id), { wrapper });
  await waitFor(() => expect(screen.result.current.data?.history).toMatchObject([historyEntry]));
  const original = client.getQueryState(['asset', unit.id])?.dataUpdatedAt;
  const saved = (await mockCache.savedUnit(unit.id))?._offline;
  mockPage.mockResolvedValue({ items: [cancelledCall] });
  const past = await renderHook(() => usePastVisits('me'), { wrapper });
  await waitFor(() => expect(past.result.current.visits).toEqual([cancelledCall]));
  const expected = [{ ...historyEntry, status: 'cancelled', job_version: 2, reported_fault: 'Rattle' }];
  await waitFor(() => expect(screen.result.current.data?.history).toMatchObject(expected));
  expect(client.getQueryState(['asset', unit.id])?.dataUpdatedAt).toBe(original);
  expect(await new Cache(mockStore, 'tech').savedUnit(unit.id)).toMatchObject({ history: expected, _offline: saved });
  expect(mockUnit).toHaveBeenCalledTimes(1);
});

it('keeps a newer job when a unit request was already in flight and respects summary-only access', async () => {
  const { wrapper } = await setup();
  const hidden = { ...historyEntry, job_id: 'shared', can_open_job: false, job_version: undefined };
  const newer = { ...historyEntry, job_id: 'newer', job_version: 3, status: 'in_progress' as const };
  let finish!: (data: unknown) => void;
  mockUnit.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const screen = await renderHook(() => useAsset(unit.id), { wrapper });
  await waitFor(() => expect(mockUnit).toHaveBeenCalled());
  mockPage.mockResolvedValue({ items: [cancelledCall, { ...cancelledCall, id: 'shared' }, { ...cancelledCall, id: 'newer' }] });
  const past = await renderHook(() => usePastVisits('me'), { wrapper });
  await waitFor(() => expect(past.result.current.visits).toHaveLength(3));
  await act(async () => { finish({ ...unit, history: [historyEntry, hidden, newer] }); });
  const expected = [{ status: 'cancelled', job_version: 2 }, { job_id: 'shared', can_open_job: false, status: 'open' }, newer];
  await waitFor(() => expect(screen.result.current.data?.history).toMatchObject(expected));
  expect((await mockCache.savedUnit(unit.id))?.history).toMatchObject(expected);
});

it('removes a job moved to a different unit without erasing other history', async () => {
  const { wrapper } = await setup();
  const other = { ...historyEntry, job_id: 'unrelated' };
  mockUnit.mockResolvedValue({ ...unit, history: [historyEntry, other] });
  const screen = await renderHook(() => useAsset(unit.id), { wrapper });
  await waitFor(() => expect(screen.result.current.data?.history).toHaveLength(2));
  mockVisit.mockResolvedValue({ ...job, id: 'recent', version: 2, asset_id: 'other' });
  const detail = await renderHook(() => useJob('recent'), { wrapper });
  await waitFor(() => expect(detail.result.current.data?.asset_id).toBe('other'));
  await waitFor(() => expect(screen.result.current.data?.history).toMatchObject([other]));
  expect((await mockCache.savedUnit(unit.id))?.history).toMatchObject([other]);
});

it('labels open records on signal loss without changing the live data or saved time', async () => {
  const { client, wrapper } = await setup();
  const report = { id: 'f', job_id: job.id, version: 1, action: 'Checked' };
  const snapshot = { id: 's', job_id: job.id, status: 'closed', events: [] };
  mockReport.mockResolvedValue(report);
  mockSession.mockResolvedValue(snapshot);
  mockVisit.mockResolvedValue(job);
  mockUnit.mockResolvedValue(unit);
  const { result, rerender } = await renderHook(() => [
    useJob(job.id), useAsset(unit.id), useFixRecord('f'), useSessionQuery('s'),
  ], { wrapper });
  await waitFor(() => expect(result.current.every(query => query.isSuccess)).toBe(true));
  const times = result.current.map(query => new Date(query.dataUpdatedAt).toISOString());
  mockOnline = false;
  await rerender(undefined);
  expect(result.current.map(query => query.data?._offline?.savedAt)).toEqual(times);
  expect(client.getQueryData(['asset', unit.id])).toEqual(unit);
  expect(client.getQueryData(['job', job.id])).toEqual(job);
  mockOnline = true;
  await rerender(undefined);
  expect(result.current.map(query => query.data?._offline?.savedAt)).toEqual(times);
  await act(async () => { await Promise.all(result.current.map(query => query.refetch())); });
  await waitFor(() => expect(result.current.every(query => query.data && !query.data._offline)).toBe(true));
});

it('refreshes a recently opened saved unit automatically when signal returns', async () => {
  const { wrapper } = await setup();
  await mockCache.put('cached_assets', unit.id, unit);
  mockUnit.mockRejectedValueOnce(new NetworkError('No connection')).mockResolvedValue({ ...unit, version: 2 });
  mockOnline = false;
  onlineManager.setOnline(false);
  try {
    const { result, rerender } = await renderHook(() => useAsset(unit.id), { wrapper });
    await waitFor(() => expect(result.current.data?._offline).toBeTruthy());
    mockOnline = true;
    await rerender(undefined);
    await act(async () => { onlineManager.setOnline(true); });
    await waitFor(() => expect(result.current.data?.version).toBe(2));
    expect(result.current.data?._offline).toBeUndefined();
  } finally {
    onlineManager.setOnline(true);
    mockOnline = true;
  }
});

it.each([403, 404, 410])('withdraws a refused unit (%s) including its offline history until a successful read', async status => {
  const { wrapper, client } = await setup();
  await mockCache.put('cached_jobs', job.id, { ...job, asset: unit, asset_id: unit.id });
  await mockCache.put('cached_assets', 'other', { ...unit, id: 'other' });
  mockUnit.mockResolvedValueOnce(unit).mockRejectedValueOnce(new ApiError(status, null))
    .mockRejectedValueOnce(new NetworkError('No signal')).mockResolvedValueOnce({ ...unit, version: 2 });
  const { result } = await renderHook(() => useAsset(unit.id), { wrapper });
  await waitFor(() => expect(result.current.data).toMatchObject(unit));
  await act(async () => { await result.current.refetch(); });
  expect(client.getQueryState(['asset', unit.id])?.error).toMatchObject({ status });
  expect(client.getQueryData(['asset', unit.id])).toBeFalsy();
  expect(await new Cache(mockStore, 'tech').savedUnit(unit.id)).toBeNull();
  expect(await mockCache.savedUnit('other')).toMatchObject({ id: 'other' });
  expect(await mockCache.get('cached_jobs', job.id)).toMatchObject({ id: job.id });
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.error).toBeInstanceOf(NetworkError));
  expect(result.current.data).toBeFalsy();
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.data?.version).toBe(2));
  expect(await mockCache.savedUnit(unit.id)).toMatchObject({ version: 2 });
});

it('withholds a mismatched unit and keeps the previous saved identity intact', async () => {
  const { wrapper } = await setup();
  await mockCache.put('cached_assets', unit.id, unit);
  mockUnit.mockResolvedValueOnce({ ...unit, id: 'different', serial: 'WRONG' });
  const { result } = await renderHook(() => useAsset(unit.id), { wrapper });
  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(result.current.error).toBeInstanceOf(ContractError);
  expect(result.current.data).toBeFalsy();
  expect(await mockCache.savedUnit('different')).toBeNull();
  expect(await mockCache.savedUnit(unit.id)).toMatchObject(unit);
});

it('uses a saved unit during a slow read, then removes the preview immediately on refusal', async () => {
  const { wrapper } = await setup();
  await mockCache.put('cached_jobs', job.id, { ...job, asset: unit, asset_id: unit.id });
  let deny!: (error: Error) => void;
  mockUnit.mockReturnValueOnce(new Promise((_, reject) => { deny = reject; }));
  const { result } = await renderHook(() => useAsset(unit.id), { wrapper });
  await waitFor(() => expect(result.current.data?._offline?.partial).toBe(true), { timeout: 2500 });
  await act(async () => { deny(new ApiError(403, null)); });
  await waitFor(() => expect(result.current.error).toMatchObject({ status: 403 }));
  expect(result.current.data).toBeFalsy();
  expect(await mockCache.savedUnit(unit.id)).toBeNull();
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

it('labels a previously live Day and visit when a refresh fails and clears the label on recovery', async () => {
  const { wrapper } = await setup();
  const page = { items: [job] };
  const visit = { ...job, id: 'other' };
  const down = new ApiError(503, null);
  mockPage.mockResolvedValueOnce(page).mockRejectedValueOnce(down).mockResolvedValue({ items: [] });
  mockVisit.mockResolvedValueOnce(visit).mockRejectedValueOnce(down).mockResolvedValue({ ...visit, version: 2 });
  const { result } = await renderHook(() => ({ day: useJobs('me'), visit: useJob(visit.id) }), { wrapper });
  await waitFor(() => expect(result.current.visit.isSuccess && result.current.day.isSuccess).toBe(true));
  const saved = new Date(result.current.visit.dataUpdatedAt).toISOString();
  const refresh = () => act(async () => { await Promise.all([result.current.day.refetch(), result.current.visit.refetch()]); });
  await refresh();
  await waitFor(() => {
    expect(result.current.day.data?._offline).toBeTruthy();
    expect(result.current.visit.data).toEqual({ ...visit, _offline: { savedAt: saved } });
  });
  expect(result.current.day.data?.items).toEqual([job]);
  await refresh();
  await waitFor(() => expect(result.current.day.data?.items).toEqual([]));
  expect(result.current.day.data?._offline).toBeUndefined();
  expect(result.current.visit.data).toEqual({ ...visit, version: 2 });
});

it('keeps the last good report and transcript labelled through a temporary refresh failure', async () => {
  const { wrapper } = await setup();
  const report = { id: 'f', job_id: job.id, version: 1, action: 'Investigated' };
  const snapshot = { id: 's', job_id: job.id, status: 'closed', events: [] };
  const down = new ApiError(503, null);
  mockReport.mockResolvedValueOnce(report).mockRejectedValueOnce(down);
  mockSession.mockResolvedValueOnce(snapshot).mockRejectedValueOnce(down);
  const { result } = await renderHook(() => ({ record: useFixRecord('f'), session: useSessionQuery('s') }), { wrapper });
  await waitFor(() => expect(result.current.record.isSuccess && result.current.session.isSuccess).toBe(true));
  await act(async () => { await Promise.all([result.current.record.refetch(), result.current.session.refetch()]); });
  await waitFor(() => {
    expect(result.current.record.data?._offline).toBeTruthy();
    expect(result.current.session.data?._offline).toBeTruthy();
  });
  expect(result.current.record.data).toMatchObject(report);
  expect(result.current.session.data).toMatchObject(snapshot);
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

it('restores a saved diagnosis through a slow read, then switches to the server events', async () => {
  const { wrapper } = await setup();
  const snapshot = { id: 's', job_id: job.id, status: 'active', events: [{ seq: 1, kind: 'symptom' }] };
  await mockCache.put('cached_sessions', 's', snapshot);
  let finish!: () => void;
  const next = { ...snapshot, events: [...snapshot.events, { seq: 2, kind: 'step_card' }] };
  mockSession.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(next); }));
  const { result } = await renderHook(() => useSessionQuery('s'), { wrapper });
  await waitFor(() => expect(result.current.data?._offline).toBeTruthy(), { timeout: 2500 });
  expect(result.current.data?.events).toEqual(snapshot.events);
  expect(result.current.isFetching).toBe(true);
  await act(async () => { finish(); });
  await waitFor(() => expect(result.current.data).toEqual(next));
});

it('withdraws a saved diagnosis and its preview when a later request refuses access', async () => {
  const { wrapper } = await setup();
  const snapshot = { id: 's', job_id: job.id, status: 'active', events: [] };
  await mockCache.put('cached_sessions', 's', snapshot);
  mockSession.mockRejectedValueOnce(new ApiError(503, null)).mockRejectedValueOnce(new ApiError(403, null));
  const { result } = await renderHook(() => useSessionQuery('s'), { wrapper });
  await waitFor(() => expect(result.current.data?._offline).toBeTruthy(), { timeout: 2500 });
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.data).toBeUndefined());
  expect(await mockCache.get('cached_sessions', 's')).toBeNull();
  mockSession.mockReturnValueOnce(new Promise(() => {}));
  await act(async () => { void result.current.refetch(); });
  await waitFor(() => expect(result.current.isFetching).toBe(true));
  expect(result.current.data).toBeUndefined();
});

it('shows a saved report until the current one arrives, then withdraws both copies on refusal', async () => {
  const { wrapper } = await setup();
  const saved = { id: 'f', job_id: job.id, version: 1, action: 'Investigated' };
  await mockCache.putDoc('fix:f', saved);
  const edited = { ...saved, version: 2, action: 'Repaired' };
  let finish!: () => void;
  mockReport.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(edited); }))
    .mockRejectedValueOnce(new ApiError(403, null));
  const { result } = await renderHook(() => useFixRecord('f'), { wrapper });
  await waitFor(() => expect(result.current.data?._offline).toBeTruthy(), { timeout: 2500 });
  expect(result.current.data).toMatchObject(saved);
  await act(async () => { finish(); });
  await waitFor(() => expect(result.current.data).toEqual(edited));
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.data).toBeUndefined());
  expect(await mockCache.getDoc('fix:f')).toBeNull();
});

it('withdraws offline report shortcuts from History and the unit when a report is refused', async () => {
  const { client, wrapper } = await setup();
  const history = ['saved-reports', 'tech'];
  const unitLinks = [...history, 'unit', 'u'];
  const reports = new Map([['f', job.id]]);
  client.setQueryData(history, reports);
  client.setQueryData(unitLinks, { jobs: new Set([job.id]), reports });
  await mockCache.putDoc('fix:f', { id: 'f', job_id: job.id, asset_id: 'u' });
  mockReport.mockRejectedValueOnce(new ApiError(403, null));
  const { result } = await renderHook(() => useFixRecord('f'), { wrapper });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(await mockCache.getDoc('fix:f')).toBeNull();
  expect(client.getQueryData(unitLinks)).toBeUndefined();
  expect(client.getQueryData(history)).toBeUndefined();
});

it('opens saved History during a slow request and accepts an empty live response', async () => {
  const { wrapper } = await setup();
  const closed = { ...job, version: 2, status: 'closed', closed_at: '2026-11-30T11:00:00Z' };
  await mockCache.put('cached_jobs', job.id, closed);
  let finish!: () => void;
  mockPage.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ items: [] }); }));
  const { result } = await renderHook(() => usePastVisits('me'), { wrapper });
  await waitFor(() => expect(result.current.visits).toEqual([closed]), { timeout: 2500 });
  expect(result.current.saved).toBe(true);
  expect(result.current.isFetching).toBe(true);
  await act(async () => { finish(); });
  await waitFor(() => expect(result.current.visits).toEqual([]));
  expect(result.current.saved).toBe(false);
});

it('keeps previous History through a failed refresh but withdraws it after access is refused', async () => {
  const { wrapper } = await setup();
  const closed = { ...job, version: 2, status: 'closed', closed_at: '2026-11-30T11:00:00Z' };
  mockPage.mockResolvedValueOnce({ items: [closed] })
    .mockRejectedValueOnce(new ApiError(503, null))
    .mockRejectedValueOnce(new ApiError(403, null))
    .mockRejectedValueOnce(new ApiError(503, null));
  const { result } = await renderHook(() => usePastVisits('me'), { wrapper });
  await waitFor(() => expect(result.current.visits).toEqual([closed]));
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.saved).toBe(true));
  expect(result.current.visits).toEqual([closed]);
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.visits).toEqual([]));
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.error).toMatchObject({ status: 503 }));
  expect(result.current.visits).toEqual([]);
});

it('keeps a refused History hidden when signal drops until a fresh response allows this list', async () => {
  const { wrapper } = await setup();
  const closed = { ...job, version: 2, status: 'closed', closed_at: '2026-11-30T11:00:00Z' };
  mockPage.mockResolvedValueOnce({ items: [closed] })
    .mockRejectedValueOnce(new ApiError(403, null))
    .mockRejectedValueOnce(new NetworkError('No connection'))
    .mockResolvedValueOnce({ items: [closed] });
  const { result, rerender } = await renderHook(() => usePastVisits('me'), { wrapper });
  await waitFor(() => expect(result.current.visits).toEqual([closed]));
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.error).toMatchObject({ status: 403 }));
  mockOnline = false;
  await rerender(undefined);
  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(result.current.visits).toEqual([]);
  mockOnline = true;
  await rerender(undefined);
  await waitFor(() => expect(mockPage).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(result.current.visits).toEqual([]);
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.visits).toEqual([closed]));
  mockOnline = false;
  await rerender(undefined);
  await waitFor(() => expect(result.current.visits).toEqual([closed]));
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

it('withholds an older answer and loads a newer check even while the session query is fresh', async () => {
  const { client, wrapper: Queries } = await setup();
  const session = { id: 's', job_id: job.id, status: 'active', created_at: job.opened_at };
  const latest = { ...session, step_count: 2 };
  const active = { ...job, status: 'in_progress', session: latest };
  const step = (n: number) => ({
    id: 'e' + n, seq: 2 * n, actor: 'brain', kind: 'step_card', created_at: job.opened_at,
    payload: { v: 1, step_number: n, for_seq: 2 * n - 1, validation: { evidence_reviewed: true },
      card: { kind: 'ask', title: 'Check ' + n, instruction: 'Inspect the unit', safety: [], citations: [], hypotheses: [] } },
  });
  mockOutbox.all.mockResolvedValue([]);
  mockPage.mockResolvedValue({ items: [active] });
  const first = { ...session, step_count: 1, events: [step(1)] };
  client.setQueryData(['session', 's'], first);
  let allow!: () => void;
  mockSession.mockReturnValue(new Promise(resolve => {
    allow = () => resolve({ ...latest, events: [step(1), step(2)] });
  }));
  const wrapper = ({ children }: { children: ReactNode }) => <Queries><WorkdayProvider>{children}</WorkdayProvider></Queries>;
  const { result } = await renderHook(useWorkday, { wrapper });
  await waitFor(() => expect(result.current.target).toEqual({ kind: 'session', id: 's' }));
  expect(result.current.session.awaiting).toBeNull();
  expect(result.current.review).toBe('Update visit');
  expect(mockSession).toHaveBeenCalledTimes(1);
  await act(async () => { allow(); });
  await waitFor(() => expect(result.current.session.awaiting?.title).toBe('Check 2'));
  expect(result.current.review).toBeNull();
  expect(mockSession).toHaveBeenCalledTimes(1);
});

it('keeps the stream active for a pending answer even when the job already counts the next step', async () => {
  const { client, wrapper: Queries } = await setup();
  const session = { id: 's', job_id: job.id, status: 'active', step_count: 1, created_at: job.opened_at };
  const active = { ...job, status: 'in_progress', session };
  mockOutbox.all.mockResolvedValue([]);
  mockPage.mockResolvedValue({ items: [active] });
  client.setQueryData(['session', 's'], { ...session, events: [
    { id: 'e', seq: 1, actor: 'tech', kind: 'symptom', created_at: job.opened_at, payload: { v: 1, text: 'Fan stopped' } },
  ] });
  const wrapper = ({ children }: { children: ReactNode }) => <Queries><WorkdayProvider>{children}</WorkdayProvider></Queries>;
  const { result } = await renderHook(useWorkday, { wrapper });
  await waitFor(() => expect(result.current.target?.id).toBe('s'));
  expect(result.current.session.pending).toBe(true);
  expect(result.current.missingStep).toBe(false);
  expect(mockSession).not.toHaveBeenCalled();
});
