import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { Text } from 'react-native';

import { Cache, cacheOwnerKey } from './cache';
import { type SqlDatabase, prepare } from './database';
import { DataProvider, invalidateFor } from './DataProvider';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox } from './outbox';

const mockAuth = {
  api: {}, refreshProfile: jest.fn(async () => undefined), state: { status: 'signedIn', user: { id: 'tech' } },
};
let mockReachable: (online: boolean) => void;
let mockDb: SqlDatabase;
let mockOpenFailure = false;

jest.mock('@/auth/session', () => ({
  useSession: () => mockAuth,
  SessionProvider: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('./network', () => ({
  watchNetwork: () => undefined, onlineNow: () => false, subscribeNetwork: (listener: (online: boolean) => void) => {
    mockReachable = listener;
    return () => undefined;
  },
}));
jest.mock('./files', () => ({ captureFiles: () => [], deleteFiles: jest.fn() }));
jest.mock('./pageImages', () => ({ deletePageImages: jest.fn() }));
jest.mock('expo-splash-screen', () => ({ hideAsync: jest.fn(async () => undefined) }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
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
    if (mockOpenFailure) {
      onError?.(new Error('Cannot open database'));
      return null;
    }
    return children;
  },
}));

async function start() {
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <DataProvider><Text>Jobs ready</Text></DataProvider>
    </QueryClientProvider>,
  );
}

it('refreshes a replayed answer without fetching every job in the workday', () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  client.setQueryData(['session', 'visit'], { id: 'visit', job_id: 'job' });
  client.setQueryData(['jobs', 'me'], { pages: [] });
  client.setQueryData(['job', 'job'], { id: 'job' });
  client.setQueryData(['job', 'other'], { id: 'other' });
  invalidateFor(client, { path: '/v1/sessions/visit/events', resource_id: 'visit' });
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
  invalidateFor(client, { path: `/v1/sessions/visit/${action}`, resource_id: 'visit' });
  expect(client.getQueryState(['job', 'job'])?.isInvalidated).toBe(true);
  expect(client.getQueryState(['jobs', 'me'])?.isInvalidated).toBe(true);
  expect(client.getQueryState(['job', 'other'])?.isInvalidated).toBe(false);
});

it('does not refresh unrelated units or jobs for a unit waiting to be linked', () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  client.setQueryData(['asset', 'other'], { id: 'other' });
  client.setQueryData(['job', 'other'], { id: 'other' });
  client.setQueryData(['assets', 'list'], []);
  invalidateFor(client, { path: '/v1/assets', resource_id: 'unit' });
  expect(client.getQueryState(['assets', 'list'])?.isInvalidated).toBe(true);
  expect(client.getQueryState(['asset', 'other'])?.isInvalidated).toBe(false);
  expect(client.getQueryState(['job', 'other'])?.isInvalidated).toBe(false);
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
