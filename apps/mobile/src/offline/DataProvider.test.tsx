import { focusManager, onlineManager, QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { AppState, Text } from 'react-native';

import { Cache, cacheOwnerKey } from './cache';
import { type SqlDatabase, prepare } from './database';
import { DataProvider, invalidateFor } from './DataProvider';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox } from './outbox';

const mockAuth = {
  upgradeRequired: false,
  api: { post: jest.fn() }, refreshProfile: jest.fn(async () => undefined), state: { status: 'signedIn', user: { id: 'tech' } },
};
let mockReachable: (online: boolean) => void;
let mockDb: SqlDatabase;
let mockOpening = false;
let mockOpenFailure = false;
let mockOnline = false;
const mockRefreshNetwork = jest.fn(async () => mockOnline);

jest.mock('@/auth/session', () => ({
  useSession: () => mockAuth,
  SessionProvider: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('./network', () => ({
  refreshNetwork: () => mockRefreshNetwork(),
  watchNetwork: () => undefined, onlineNow: () => mockOnline, subscribeNetwork: (listener: (online: boolean) => void) => {
    mockReachable = listener;
    return () => undefined;
  },
}));
jest.mock('./files', () => ({ captureFiles: () => [], deleteFiles: jest.fn() }));
jest.mock('./pageImages', () => ({ deletePageImages: jest.fn(), reconcilePageImages: jest.fn() }));
jest.mock('expo-splash-screen', () => ({ hideAsync: jest.fn(async () => undefined) }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
const mockRemovals = jest.fn<Promise<string[]>, []>(async () => []);
jest.mock('expo-sqlite/kv-store', () => ({
  SQLiteStorage: class {
    getAllKeysAsync() { return mockRemovals(); }
    removeItemSync() { return true; }
  },
}));
jest.mock('react-native-reanimated', () => ({
  View: jest.requireActual('react-native').View,
  FadeIn: { duration: () => undefined },
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: (value: number) => ({ value }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
}));
jest.mock('expo-sqlite', () => ({
  useSQLiteContext: () => mockDb,
  SQLiteProvider({ children, onError }: { children: ReactNode; onError?: (e: Error) => void }) {
    if (mockOpening) return null;
    if (mockOpenFailure) {
      onError?.(new Error('Cannot open database'));
      return null;
    }
    return children;
  },
}));

async function start(client = new QueryClient()) {
  await render(
    <QueryClientProvider client={client}>
      <DataProvider><Text>Jobs ready</Text></DataProvider>
    </QueryClientProvider>,
  );
}

it('keeps the workday locked until refused visits are removed after a restart', async () => {
  mockDb = nodeDatabase();
  const cache = new Cache(await prepare(mockDb), 'tech');
  await cache.putMeta(cacheOwnerKey, 'tech');
  await cache.put('cached_sessions', 's', { id: 's' });
  let release!: (keys: string[]) => void;
  mockRemovals.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  await start();
  expect(screen.queryByText('Jobs ready')).toBeNull();
  await act(() => release([JSON.stringify(['tech', 'session', 's', Date.now()])]));
  expect(await screen.findByText('Jobs ready')).toBeTruthy();
  expect(await cache.get('cached_sessions', 's')).toBeNull();
});

it('reads an observed visit once after saving a whole offline batch, then refreshes it on the next batch', async () => {
  mockDb = nodeDatabase();
  const store = await prepare(mockDb);
  const cache = new Cache(store, 'tech');
  await cache.putMeta(cacheOwnerKey, 'tech');
  const outbox = new Outbox(store, 'tech');
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const queryKey = ['session', 'visit'];
  const session = { id: 'visit', job_id: 'job', created_at: '2026-12-12T10:00:00Z', status: 'active', step_count: 1 };
  const fetchVisit = jest.fn(async () => client.getQueryData(queryKey));
  const symptom = { id: 'issue', kind: 'symptom', seq: 1, actor: 'tech', created_at: session.created_at,
    payload: { v: 1, text: 'Fan stopped' } };
  const visit = { ...session, events: [symptom] };
  await cache.put('cached_sessions', session.id, visit);
  client.setQueryData(queryKey, visit);
  const observer = new QueryObserver(client, { queryKey, queryFn: fetchVisit, staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => undefined);
  await start(client);
  expect(await screen.findByText('Jobs ready')).toBeTruthy();
  try {
    let seq = symptom.seq;
    for (const size of [20, 1]) {
      const results = [];
      for (let idx = 0; idx < size; idx++) {
        const id = 'note-' + ++seq;
        const body = { id, kind: 'note', payload: { v: 1, text: id } };
        const event = { ...body, seq, actor: 'tech', actor_user_id: 'tech', created_at: session.created_at };
        await outbox.enqueue({ id, resourceId: session.id, method: 'POST', path: '/v1/sessions/visit/events', body });
        results.push({ id, status: 201, body: { session, event, position: 'pending' } });
      }
      mockAuth.api.post.mockResolvedValueOnce({ results });
      mockOnline = true;
      await act(async () => { mockReachable(true); });
      await waitFor(async () => expect((await outbox.status()).pending).toBe(0));
      await waitFor(() => expect(fetchVisit).toHaveBeenCalled());
      expect(fetchVisit).toHaveBeenCalledTimes(1);
      const events = client.getQueryData<{ events: unknown[] }>(queryKey)?.events;
      expect(events).toHaveLength(seq);
      expect(events?.[0]).toEqual(symptom);
      fetchVisit.mockClear();
    }
  } finally {
    mockOnline = false;
    unsubscribe();
    client.clear();
  }
});

it('refreshes a replayed answer without fetching every job in the workday', () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  client.setQueryData(['session', 'visit'], { id: 'visit', job_id: 'job' });
  client.setQueryData(['jobs', 'me'], { pages: [] });
  client.setQueryData(['job', 'job'], { id: 'job' });
  client.setQueryData(['job', 'other'], { id: 'other' });
  client.setQueryData(['drafts', 'me', 'count'], 1);
  client.setQueryData(['drafts', 'me', 'list'], [{ kind: 'reading' }]);
  invalidateFor(client, [{ row: { path: '/v1/sessions/visit/events', resource_id: 'visit' } }]);
  expect(client.getQueryState(['drafts', 'me', 'count'])?.isInvalidated).toBe(true);
  expect(client.getQueryState(['drafts', 'me', 'list'])?.isInvalidated).toBe(true);
  expect(client.getQueryState(['session', 'visit'])?.isInvalidated).toBe(true);
  for (const key of [['jobs', 'me'], ['job', 'job'], ['job', 'other']]) {
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
  }
});

it.each(['abandon', 'close'])('refreshes the list and the affected job after %s', (action) => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  client.setQueryData(['session', 'visit'], { id: 'visit', job_id: 'job' });
  client.setQueryData(['job', 'job'], { id: 'job' });
  client.setQueryData(['job', 'other'], { id: 'other' });
  client.setQueryData(['jobs', 'me'], { pages: [] });
  invalidateFor(client, [{ row: { path: `/v1/sessions/visit/${action}`, resource_id: 'visit' } }]);
  expect(client.getQueryState(['job', 'job'])?.isInvalidated).toBe(true);
  expect(client.getQueryState(['jobs', 'me'])?.isInvalidated).toBe(true);
  expect(client.getQueryState(['job', 'other'])?.isInvalidated).toBe(false);
});

it('does not refresh unrelated units or jobs for a unit waiting to be linked', () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  client.setQueryData(['asset', 'other'], { id: 'other' });
  client.setQueryData(['job', 'other'], { id: 'other' });
  client.setQueryData(['assets', 'list'], []);
  invalidateFor(client, [{ row: { path: '/v1/assets', resource_id: 'unit' } }]);
  expect(client.getQueryState(['assets', 'list'])?.isInvalidated).toBe(true);
  expect(client.getQueryState(['asset', 'other'])?.isInvalidated).toBe(false);
  expect(client.getQueryState(['job', 'other'])?.isInvalidated).toBe(false);
});

it.each([
  ['fix-record', 'repair'],
  ['jobs', 'me'],
  ['follow-up', 'job', 'tech'],
])('rechecks %s on return even when a read from before the switch is still pending', async (...queryKey) => {
  mockDb = nodeDatabase();
  await prepare(mockDb);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  const changed = { version: 2 };
  const old = { version: 1 };
  let finish!: (value: typeof old) => void;
  const delayed = new Promise<typeof old>(resolve => { finish = resolve; });
  const read = jest.fn().mockReturnValueOnce(delayed).mockResolvedValue(changed);
  mockOnline = true;
  await start(client);
  expect(await screen.findByText('Jobs ready')).toBeTruthy();
  client.setQueryData(queryKey, old);
  const unsubscribe = new QueryObserver(client, { queryKey, queryFn: read }).subscribe(() => undefined);
  try {
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => { focusManager.setFocused(false); });
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => { focusManager.setFocused(true); });
    await act(async () => { finish(old); });
    expect(client.getQueryData(queryKey)).toEqual(changed);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
    focusManager.setFocused(undefined);
    client.clear();
    mockOnline = false;
  }
});

it.each(['job', 'session', 'asset', 'fix-record'])(
  'rechecks an open %s when the previous refresh was interrupted by loss of signal',
  async kind => {
    mockDb = nodeDatabase();
    await prepare(mockDb);
    const client = new QueryClient({ defaultOptions: { queries: { networkMode: 'always', gcTime: Infinity, retry: false } } });
    const queryKey = [kind, 'record'];
    const first = { version: 1 };
    const current = { version: 2 };
    let finish!: (value: typeof first) => void;
    const delayed = new Promise<typeof first>(resolve => { finish = resolve; });
    const read = jest.fn().mockReturnValueOnce(delayed).mockResolvedValue(current);
    mockOnline = true;
    await start(client);
    await screen.findByText('Jobs ready');
    client.setQueryData(queryKey, first);
    const stop = new QueryObserver(client, { queryKey, queryFn: read, refetchOnReconnect: 'always' })
      .subscribe(() => undefined);
    try {
      await act(async () => {
        mockOnline = false;
        onlineManager.setOnline(false);
        mockReachable(false);
      });
      expect(client.getQueryData(queryKey)).toEqual(first);
      expect(read).toHaveBeenCalledTimes(1);
      await act(async () => {
        mockOnline = true;
        onlineManager.setOnline(true);
        mockReachable(true);
      });
      await act(async () => { finish(first); });
      expect(client.getQueryData(queryKey)).toEqual(current);
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      onlineManager.setOnline(true);
      client.clear();
      mockOnline = false;
    }
  },
);

it('still opens a saved record and finishes local reads when signal drops', async () => {
  mockDb = nodeDatabase();
  await prepare(mockDb);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  mockOnline = true;
  await start(client);
  await screen.findByText('Jobs ready');
  const firstLoad = ['job', 'opening'];
  const local = ['job', 'open', 'opening', 'tech'];
  const drafts = ['drafts', 'tech'];
  const keys = [firstLoad, local, drafts];
  client.setQueryData(local, { version: 1 });
  client.setQueryData(drafts, { version: 1 });
  let finish!: () => void;
  const read = new Promise<void>(resolve => { finish = resolve; });
  const stops = keys.map(queryKey => new QueryObserver(client, {
    queryKey, queryFn: async () => { await read; return { version: 2 }; },
  }).subscribe(() => undefined));
  try {
    await act(async () => { mockOnline = false; mockReachable(false); });
    for (const key of keys) expect(client.getQueryState(key)?.fetchStatus).toBe('fetching');
    await act(async () => { finish(); });
    for (const key of keys) expect(client.getQueryData(key)).toEqual({ version: 2 });
  } finally {
    stops.forEach(stop => stop());
    client.clear();
    mockOnline = false;
  }
});

it('rechecks offline status on return, even if no change arrived in the background', async () => {
  mockDb = nodeDatabase();
  await prepare(mockDb);
  const events = jest.mocked(AppState.addEventListener).mockClear();
  await start();
  expect(await screen.findByText('Jobs ready')).toBeTruthy();
  mockRefreshNetwork.mockClear();
  const change = events.mock.calls.find(([event]) => event === 'change')?.[1];
  expect(change).toBeDefined();
  await act(async () => { change?.('background'); });
  expect(mockRefreshNetwork).not.toHaveBeenCalled();
  await act(async () => { change?.('active'); });
  expect(mockRefreshNetwork).toHaveBeenCalledTimes(1);
});

it('checks the signed-in profile as soon as the phone reconnects', async () => {
  mockDb = nodeDatabase();
  await prepare(mockDb);
  mockOpenFailure = false;
  await start();
  expect(await screen.findByText('Jobs ready')).toBeTruthy();
  mockAuth.refreshProfile.mockClear();
  await act(async () => { mockReachable(true); });
  await waitFor(() => expect(mockAuth.refreshProfile).toHaveBeenCalledTimes(1));
});

it('only checks access after restarting a retired version, without replaying saved jobs', async () => {
  mockDb = nodeDatabase();
  const store = await prepare(mockDb);
  await new Cache(store, 'tech').putMeta(cacheOwnerKey, 'tech');
  const outbox = new Outbox(store, 'tech');
  await outbox.enqueue({ id: 'queued', resourceId: 'job', method: 'POST', path: '/v1/jobs', body: {} });
  mockAuth.api.post.mockClear();
  mockAuth.refreshProfile.mockClear();
  mockAuth.upgradeRequired = true;
  mockOnline = true;
  try {
    await start();
    await screen.findByText('Jobs ready');
    await act(async () => { mockReachable(true); });
    expect(mockAuth.refreshProfile).toHaveBeenCalled();
    expect(mockAuth.api.post).not.toHaveBeenCalled();
    expect((await outbox.get('queued'))?.status).toBe('pending');
  } finally {
    mockAuth.upgradeRequired = false;
    mockOnline = false;
  }
});

it('keeps the launch screen visible before SQLite mounts the account', async () => {
  mockOpening = true;
  try {
    await start();
    expect(screen.queryByText('Jobs ready')).toBeNull();
    expect(screen.getByLabelText('DuctDelta Field service')).toBeVisible();
  } finally {
    mockOpening = false;
  }
});

it('keeps the launch screen until the account can see its own saved work', async () => {
  mockDb = nodeDatabase();
  await prepare(mockDb);
  const ready = Promise.withResolvers<Awaited<ReturnType<Outbox['status']>>>();
  const status = jest.spyOn(Outbox.prototype, 'status').mockReturnValueOnce(ready.promise);
  try {
    await start();
    await waitFor(() => expect(status).toHaveBeenCalled());
    expect(screen.queryByText('Jobs ready')).toBeNull();
    expect(screen.getByLabelText('DuctDelta Field service')).toBeVisible();
    await act(async () => ready.resolve({ pending: 0, needsAttention: 0, lastSyncedAt: null }));
    expect(await screen.findByText('Jobs ready')).toBeTruthy();
    expect(screen.queryByLabelText('DuctDelta Field service')).toBeNull();
  } finally {
    status.mockRestore();
  }
});

it('lets the technician retry opening local storage before rendering any visits', async () => {
  const db = nodeDatabase();
  await prepare(db);
  mockDb = db;
  mockOpenFailure = true;
  await start();
  expect(screen.queryByText('Jobs ready')).toBeNull();
  const retry = await screen.findByRole('button', { name: 'Try again' });
  mockOpenFailure = false;
  await fireEvent.press(retry);
  expect(await screen.findByText('Jobs ready')).toBeTruthy();
});

it('keeps queued changes through a failed interrupted-upload recovery and a retry', async () => {
  const db = nodeDatabase();
  mockDb = db;
  mockOpenFailure = false;
  const store = await prepare(db);
  await new Cache(store, 'tech').putMeta(cacheOwnerKey, 'tech');
  const outbox = new Outbox(store, 'tech');
  await outbox.enqueue({ id: 'job', resourceId: 'job', method: 'POST', path: '/v1/jobs', body: {} });
  await outbox.markSyncing(['job']);
  await db.execAsync("CREATE TRIGGER busy BEFORE UPDATE ON outbox_mutations BEGIN SELECT RAISE(ABORT, 'busy'); END;");
  await start();
  expect(screen.queryByText('Jobs ready')).toBeNull();
  const retry = await screen.findByRole('button', { name: 'Try again' });
  expect((await outbox.get('job'))?.status).toBe('syncing');
  await db.execAsync('DROP TRIGGER busy;');
  await fireEvent.press(retry);
  expect(await screen.findByText('Jobs ready')).toBeTruthy();
  expect((await outbox.get('job'))?.status).toBe('pending');
});

it('keeps the account closed until the initial outbox count can be checked', async () => {
  mockDb = nodeDatabase();
  await prepare(mockDb);
  const status = jest.spyOn(Outbox.prototype, 'status').mockRejectedValueOnce(new Error('busy'));
  try {
    await start();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByText('Jobs ready')).toBeNull();
    await fireEvent.press(retry);
    expect(await screen.findByText('Jobs ready')).toBeTruthy();
  } finally {
    status.mockRestore();
  }
});
