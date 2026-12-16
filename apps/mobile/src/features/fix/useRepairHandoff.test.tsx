import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { ApiError, NetworkError } from '@/api/errors';
import type { FixRecord } from '@/api/schemas';
import { Cache, cacheOwnerKey } from '@/offline/cache';
import { prepare } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { useRepairHandoff } from './useRepairHandoff';

const mockCopy = jest.fn();
const mockGet = jest.fn();
let mockOnline = true;
let mockActive = true;
let mockFocused = true;
let mockCache: Cache;
jest.mock('expo-clipboard', () => ({ setStringAsync: (...args: unknown[]) => mockCopy(...args) }));
jest.mock('expo-router', () => ({ useIsFocused: () => mockFocused }));
jest.mock('@/offline/appState', () => ({ useAppActive: () => mockActive }));
jest.mock('@/offline/network', () => ({ useOnline: () => mockOnline }));
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ cache: mockCache }) }));
jest.mock('@/auth/session', () => ({ useApi: () => ({ get: mockGet }) }));
jest.mock('@/ui', () => ({ color: { bg: { surface: 'white' } }, haptics: { success: jest.fn() } }));
jest.mock('@/ui/TopBar', () => ({}));
jest.mock('@/ui/AppModal', () => ({}));

const saved: FixRecord = {
  current_for_job: true,
  id: 'report', job_id: 'job', asset_id: 'unit', symptom: 'Noise', root_cause: 'Loose mount', action: 'Replaced mount',
  parts_used: [], refrigerant: [], confirmed_by: 'me', version: 2, fsm_summary: 'Replaced mount', outcome: 'pending',
  confirmed_at: '2026-11-02T11:00:00Z', editable_until: '2026-11-03T11:00:00Z',
  notes: 'Verification: Ran quietly', service_result: 'restored',
};
const corrected = { ...saved, version: 3, action: 'Inspected mount', service_result: 'unverified' as const,
  notes: 'Verification: No power', fsm_summary: 'Inspected mount' };
const key = ['fix-record', saved.id];

async function openReport() {
  mockOnline = mockActive = mockFocused = true;
  mockGet.mockReset();
  mockCopy.mockReset().mockResolvedValue(true);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  mockCache = new Cache(await prepare(nodeDatabase()), 'me');
  await mockCache.putMeta(cacheOwnerKey, 'me');
  await mockCache.putDoc('fix:report', saved);
  client.setQueryData(key, saved);
  const hook = await renderHook(() => useRepairHandoff(client.getQueryData<FixRecord>(key)), {
    wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  return { ...hook, client };
}

it('holds the old summary, updates the visible and saved copies and requires another tap', async () => {
  const { result, client, rerender } = await openReport();
  mockGet.mockResolvedValue(corrected);
  await act(() => result.current.copy(saved.fsm_summary));
  expect(mockCopy).not.toHaveBeenCalled();
  expect(result.current.notice).toContain('report changed');
  expect(client.getQueryData(key)).toEqual(corrected);
  expect(await mockCache.getDoc('fix:report')).toMatchObject(corrected);
  await rerender({});
  await act(() => result.current.copy(corrected.fsm_summary));
  expect(mockCopy).toHaveBeenCalledWith(corrected.fsm_summary, { android: { isSensitive: true } });
  expect(mockGet).toHaveBeenCalledTimes(2);
});

it('blocks a different visit, an old response and an offline fallback without discarding the saved report', async () => {
  const { result, client } = await openReport();
  mockGet.mockResolvedValueOnce({ ...saved, job_id: 'other' }).mockResolvedValueOnce({ ...saved, version: 1 })
    .mockRejectedValueOnce(new NetworkError('Lost signal'));
  for (let i = 0; i < 3; i++) {
    await act(async () => { expect(await result.current.verify()).toBe(false); });
    expect(client.getQueryData(key)).toEqual(saved);
    expect(await mockCache.getDoc('fix:report')).toMatchObject(saved);
  }
  expect(result.current.notice).toContain('Nothing copied');
});

it('lets an offline technician copy the saved internal summary without approving a customer message', async () => {
  const { result, rerender } = await openReport();
  mockOnline = false;
  await rerender({});
  await act(async () => { expect(await result.current.verify()).toBe(false); });
  await act(() => result.current.copy(saved.fsm_summary));
  expect(mockCopy).toHaveBeenCalledTimes(1);
  expect(mockGet).not.toHaveBeenCalled();
});

it('cancels the outstanding request on background and ignores duplicate taps and late replies', async () => {
  const { result, rerender } = await openReport();
  const response = Promise.withResolvers<FixRecord>();
  mockGet.mockReturnValue(response.promise);
  let first!: Promise<void>;
  await act(async () => { first = result.current.copy(saved.fsm_summary); });
  await act(async () => { expect(await result.current.verify()).toBe(false); });
  expect(mockGet).toHaveBeenCalledTimes(1);
  mockActive = false;
  await rerender({});
  expect(mockGet.mock.calls[0][2].signal.aborted).toBe(true);
  await act(async () => { response.resolve(saved); await first; });
  expect(mockCopy).not.toHaveBeenCalled();
});

it('leaves a copy failure behind on another screen without reverting the corrected report', async () => {
  const { result, rerender, client } = await openReport();
  mockGet.mockResolvedValueOnce(corrected);
  await act(() => result.current.copy(saved.fsm_summary));
  expect(result.current.notice).toContain('report changed');
  mockFocused = false;
  await rerender({});
  mockFocused = true;
  await rerender({});
  expect(result.current.notice).toBe('');
  expect(client.getQueryData(key)).toEqual(corrected);
  expect(mockCopy).not.toHaveBeenCalled();
});

it('blocks a second audience until the first clipboard write settles in either order', async () => {
  const { result } = await openReport();
  const customer = Promise.withResolvers<void>();
  const office = Promise.withResolvers<boolean>();
  mockGet.mockResolvedValue(saved);
  mockCopy.mockReturnValueOnce(office.promise);
  let first!: Promise<void>;
  await act(async () => { first = result.current.runCopy(() => customer.promise); });
  expect(result.current.checking).toBe(true);
  await act(() => result.current.copy(saved.fsm_summary));
  expect(mockCopy).not.toHaveBeenCalled();
  await act(async () => { customer.resolve(); await first; });
  expect(result.current.checking).toBe(false);

  let second!: Promise<void>;
  await act(async () => { second = result.current.copy(saved.fsm_summary); });
  expect(mockCopy).toHaveBeenCalledTimes(1);
  expect(result.current.checking).toBe(true);
  const next = jest.fn().mockResolvedValue(undefined);
  await act(() => result.current.runCopy(next));
  expect(next).not.toHaveBeenCalled();
  await act(async () => { office.resolve(false); await second; });
  expect(result.current.checking).toBe(false);
  expect(result.current.result).toEqual({ copied: false, text: saved.fsm_summary });
  await act(() => result.current.dismiss());
  await act(() => result.current.runCopy(next));
  expect(next).toHaveBeenCalledTimes(1);
});

it('clears a report when the server refuses access on copy', async () => {
  const { result, client } = await openReport();
  mockGet.mockRejectedValue(new ApiError(403, null));
  await act(() => result.current.copy(saved.fsm_summary));
  expect(mockCopy).not.toHaveBeenCalled();
  expect(client.getQueryData(key)).toBeNull();
  expect(await mockCache.getDoc('fix:report')).toBeNull();
});

it('checks the displayed text even if a correction kept the version', async () => {
  const { result, client } = await openReport();
  mockGet.mockResolvedValueOnce({ ...corrected, version: saved.version, fsm_summary: saved.fsm_summary });
  await act(async () => { expect(await result.current.verify()).toBe(false); });
  expect(client.getQueryData(key)).toMatchObject({ service_result: 'unverified' });
});

it('withdraws a customer update on reopening even when no report fields changed', async () => {
  const { result, client, rerender } = await openReport();
  const historical = { ...saved, current_for_job: false };
  mockGet.mockResolvedValue(historical);
  await act(async () => { expect(await result.current.verify()).toBe(false); });
  expect(client.getQueryData(key)).toEqual(historical);
  expect(await mockCache.getDoc('fix:report')).toMatchObject(historical);
  expect(result.current.notice).toContain('Nothing copied');
  await rerender({});
  await act(async () => { expect(await result.current.verify()).toBe(false); });
  await act(() => result.current.copy(saved.fsm_summary));
  expect(mockCopy).toHaveBeenCalledTimes(1);
  expect(mockCopy).toHaveBeenCalledWith(saved.fsm_summary, { android: { isSensitive: true } });
});

it('needs positive confirmation from the server before offering customer text', async () => {
  const { result } = await openReport();
  mockGet.mockResolvedValue({ ...saved, current_for_job: undefined });
  await act(async () => { expect(await result.current.verify()).toBe(false); });
  expect(result.current.notice).toContain('Nothing copied');
});

it('refreshes the job behind a retired receipt without expiring a later visit', async () => {
  const { client, rerender } = await openReport();
  const job = ['job', saved.job_id];
  const list = ['jobs', 'me'];
  client.setQueryData(job, { status: 'closed', fix_record_id: saved.id });
  client.setQueryData(list, { pages: [] });
  client.setQueryData(key, { ...saved, current_for_job: false });
  await rerender({});
  expect(client.getQueryState(job)?.isInvalidated).toBe(true);
  expect(client.getQueryState(list)?.isInvalidated).toBe(true);
  client.setQueryData(job, { status: 'closed', fix_record_id: 'second' });
  client.setQueryData(list, { pages: [] });
  client.setQueryData(key, { ...saved, current_for_job: false, version: 3 });
  await rerender({});
  expect(client.getQueryState(job)?.isInvalidated).toBe(false);
  expect(client.getQueryState(list)?.isInvalidated).toBe(false);
});

it('keeps a newer receipt if the check returns late', async () => {
  const { result, client } = await openReport();
  const pending = Promise.withResolvers<FixRecord>();
  mockGet.mockReturnValueOnce(pending.promise);
  let check!: Promise<boolean>;
  await act(async () => { check = result.current.verify(); });
  client.setQueryData(key, corrected);
  await mockCache.putDoc('fix:report', corrected);
  await act(async () => { pending.resolve(saved); expect(await check).toBe(false); });
  expect(client.getQueryData(key)).toEqual(corrected);
  expect(await mockCache.getDoc('fix:report')).toMatchObject(corrected);
});
