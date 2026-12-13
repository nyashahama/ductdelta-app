import { act, renderHook } from '@testing-library/react-native';

import { dispatch, isBlocked, reportBlockedBack } from '@/features/draftNavigation.testutil';
import { Cache } from '@/offline/cache';
import { cacheOwnerKey, prepare, type LocalStore } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { emptyFix } from './fixForm';
import { useRepairDraft } from './RepairDraft';
import * as storage from './repairDraftStore';

let mockStore: LocalStore;
jest.mock('expo-router', () => jest.requireActual('../draftNavigation.testutil').routerHooks);
jest.mock('@/auth/session', () => ({ useSignedIn: () => ({ user: { id: 'me' } }) }));
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ store: mockStore }) }));
jest.mock('@/features/RecordUnavailable', () => ({}));
jest.mock('@/ui', () => ({}));

const job = { kind: 'job', id: 'job', assetId: 'unit', proposal: null, evidence: null } as const;
const session = { ...job, kind: 'session', proposal: 4, evidence: 'reading' } as const;
const initial = { ...emptyFix(null), action: 'Cleaned grille' };
const updated = { ...initial, action: 'Cleaned grille and replaced filter' };
beforeEach(async () => {
  jest.restoreAllMocks();
  dispatch.mockClear();
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
});

it('keeps a follow-up reading and the work entered in the same batch', async () => {
  const { result } = await renderHook(() => useRepairDraft(session, initial, null));
  await act(async () => {
    result.current.changeForm(updated);
    result.current.changeAfter(4.8);
  });
  expect(await storage.readRepairDraft(mockStore, 'me', session)).toMatchObject({ after: 4.8, form: updated });
});

it('waits for the newest repair before continuing Back once', async () => {
  let first!: (ok: boolean) => void;
  let last!: (ok: boolean) => void;
  jest.spyOn(storage, 'writeRepairDraft')
    .mockReturnValueOnce(new Promise(resolve => { first = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { last = resolve; }));
  const { result } = await renderHook(() => useRepairDraft(job, initial, null));
  await act(async () => {
    result.current.changeForm(initial);
    result.current.changeForm(updated);
  });
  expect(isBlocked()).toBe(true);
  await act(async () => reportBlockedBack());
  await act(async () => first(false));
  expect(result.current.exit.leaving).toBe('saving');
  expect(dispatch).not.toHaveBeenCalled();
  await act(async () => last(true));
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(isBlocked()).toBe(false);
});

it('retries the same report with its follow-up and does not submit or leave', async () => {
  const { result } = await renderHook(() => useRepairDraft(session, initial, null));
  await act(async () => result.current.changeForm(updated));
  jest.spyOn(storage, 'writeRepairDraft').mockRejectedValueOnce(new Error('disk full'));
  await act(async () => result.current.changeAfter(4.8));
  expect(isBlocked()).toBe(true);
  await act(async () => reportBlockedBack());
  expect(result.current.exit.leaving).toBe('failed');
  await act(async () => result.current.exit.keep());
  await act(async () => result.current.retry());
  expect(result.current.status).toBe('saved');
  expect(isBlocked()).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();
  expect(await storage.readRepairDraft(mockStore, 'me', session)).toMatchObject({ after: 4.8, form: updated });
  expect(await mockStore.write(db => db.getAllAsync('SELECT id FROM outbox_mutations', []))).toEqual([]);
});

it('keeps the last durable report after an explicit choice to leave an unsaved change', async () => {
  const { result } = await renderHook(() => useRepairDraft(job, initial, null));
  await act(async () => result.current.changeForm(initial));
  jest.spyOn(storage, 'writeRepairDraft').mockResolvedValueOnce(false);
  await act(async () => result.current.changeForm(updated));
  expect(isBlocked()).toBe(true);
  await act(async () => reportBlockedBack());
  await act(async () => result.current.exit.discard());
  expect(isBlocked()).toBe(false);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(await storage.readRepairDraft(mockStore, 'me', job)).toMatchObject({ form: initial });
});
