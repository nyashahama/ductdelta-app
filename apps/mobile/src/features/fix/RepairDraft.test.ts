import { act, renderHook } from '@testing-library/react-native';

import { Cache } from '@/offline/cache';
import { cacheOwnerKey, prepare, type LocalStore } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { emptyFix } from './fixForm';
import { useRepairDraft } from './RepairDraft';
import * as storage from './repairDraftStore';

let mockStore: LocalStore;
const mockGuard = jest.fn();
jest.mock('expo-router', () => ({
  usePreventRemove: (blocked: boolean, request: unknown) => mockGuard(blocked, request),
}));
jest.mock('@/auth/session', () => ({ useSignedIn: () => ({ user: { id: 'me' } }) }));
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ store: mockStore }) }));
jest.mock('@/features/RecordUnavailable', () => ({}));
jest.mock('@/ui', () => ({}));

const job = { kind: 'job', id: 'job', assetId: 'unit', proposal: null, evidence: null } as const;
const session = { ...job, kind: 'session', proposal: 4, evidence: 'reading' } as const;
const initial = { ...emptyFix(null), action: 'Cleaned grille' };
const updated = { ...initial, action: 'Cleaned grille and replaced filter' };
const guard = () => mockGuard.mock.calls.at(-1)!;
async function back(repeat: () => void) {
  expect(guard()?.[0]).toBe(true);
  await act(async () => guard()[1]({ repeat }));
}

beforeEach(async () => {
  jest.restoreAllMocks();
  mockGuard.mockClear();
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
});

it('waits for the newest repair before continuing Back once', async () => {
  let first!: (ok: boolean) => void;
  let last!: (ok: boolean) => void;
  jest.spyOn(storage, 'writeRepairDraft')
    .mockReturnValueOnce(new Promise(resolve => { first = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { last = resolve; }));
  const { result } = await renderHook(() => useRepairDraft(job, initial, null));
  const repeat = jest.fn();
  await act(async () => {
    result.current.changeForm(initial);
    result.current.changeForm(updated);
  });
  await back(repeat);
  await act(async () => first(false));
  expect(result.current.exit.leaving).toBe('saving');
  expect(repeat).not.toHaveBeenCalled();
  await act(async () => last(true));
  expect(repeat).toHaveBeenCalledTimes(1);
  expect(guard()[0]).toBe(false);
});

it('retries the same report with its follow-up and does not submit or leave', async () => {
  const { result } = await renderHook(() => useRepairDraft(session, initial, null));
  const repeat = jest.fn();
  await act(async () => result.current.changeForm(updated));
  jest.spyOn(storage, 'writeRepairDraft').mockRejectedValueOnce(new Error('disk full'));
  await act(async () => result.current.changeAfter(4.8));
  await back(repeat);
  expect(result.current.exit.leaving).toBe('failed');
  await act(async () => result.current.exit.keep());
  await act(async () => result.current.retry());
  expect(result.current.status).toBe('saved');
  expect(guard()[0]).toBe(false);
  expect(repeat).not.toHaveBeenCalled();
  expect(await storage.readRepairDraft(mockStore, 'me', session)).toMatchObject({ after: 4.8, form: updated });
  expect(await mockStore.write(db => db.getAllAsync('SELECT id FROM outbox_mutations', []))).toEqual([]);
});

it('keeps the last durable report after an explicit choice to leave an unsaved change', async () => {
  const { result } = await renderHook(() => useRepairDraft(job, initial, null));
  const repeat = jest.fn();
  await act(async () => result.current.changeForm(initial));
  jest.spyOn(storage, 'writeRepairDraft').mockResolvedValueOnce(false);
  await act(async () => result.current.changeForm(updated));
  await back(repeat);
  await act(async () => result.current.exit.discard());
  expect(guard()[0]).toBe(false);
  expect(repeat).toHaveBeenCalledTimes(1);
  expect(await storage.readRepairDraft(mockStore, 'me', job)).toMatchObject({ form: initial });
});
