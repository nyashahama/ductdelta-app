import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { Text } from 'react-native';

import { Cache, cacheOwnerKey } from './cache';
import { type SqlDatabase, prepare } from './database';
import { DataProvider } from './DataProvider';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox } from './outbox';

const mockAuth = {
  api: {}, state: { status: 'signedIn', user: { id: 'tech' } }, onSignOut: () => () => undefined,
};
let mockDb: SqlDatabase;
let mockOpenFailure = false;

jest.mock('@/auth/session', () => ({ useSession: () => mockAuth }));
jest.mock('./network', () => ({
  watchNetwork: () => undefined, onlineNow: () => false, subscribeNetwork: () => () => undefined,
}));
jest.mock('./files', () => ({ pendingFiles: () => [], deleteFiles: jest.fn() }));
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
