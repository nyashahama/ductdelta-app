import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';

import SignOut from '@/app/profile/sign-out';
import Attention from '@/app/sync/attention';
import SyncStatus from '@/app/sync/index';
import UpdateRequired from '@/app/update';

const mockRetry = jest.fn();
const mockRows = jest.fn();
jest.mock('@/offline/useOutbox', () => ({ useOutboxRows: () => mockRows() }));
jest.mock('@/offline/network', () => ({ useOnline: () => true }));
jest.mock('@/offline/DataProvider', () => ({
  useData: () => ({ cache: { pageCount: async () => 2, draftCount: async () => 0 } }),
  useSyncState: () => ({ pending: 0, needsAttention: 0, phase: 'idle' }),
}));
jest.mock('@/auth/session', () => ({
  useSignedIn: () => ({ user: { id: 'tech', name: 'Tech' } }), useSession: () => ({}),
}));
jest.mock('expo-router', () => ({ useLocalSearchParams: () => ({}), router: {} }));
jest.mock('@/ui/Sheet', () => ({ Sheet: () => null }));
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

beforeEach(() => {
  mockRetry.mockReset();
  mockRows.mockReturnValue({ rows: [], loaded: true, failed: true, retry: mockRetry });
});

it.each([SyncStatus, Attention])('offers recovery if the queue cannot be read on %p', async (Page) => {
  await render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } })}><Page /></QueryClientProvider>);
  expect(screen.queryByText('All caught up')).toBeNull();
  expect(screen.queryByText('Nothing needs you')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(mockRetry).toHaveBeenCalledTimes(1);
});

it('warns on sign-out when the queue cannot be checked', async () => {
  await render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } })}><SignOut /></QueryClientProvider>);
  expect(await screen.findByRole('button', { name: 'Delete and sign out' })).toBeTruthy();
  expect(screen.queryByText(/Your changes are synced/)).toBeNull();
});

it('warns when a local change exists before the sync counters catch up', async () => {
  mockRows.mockReturnValue({ rows: [{ id: 'queued', status: 'pending' }], loaded: true, failed: false, retry: mockRetry });
  await render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } })}><SignOut /></QueryClientProvider>);
  expect(await screen.findByText('Review unsent work')).toBeTruthy();
});

it('explains how to keep unsent work through a required update, even before the counters refresh', async () => {
  const saved = { created_at: '2026-12-02T12:30:00Z' };
  mockRows.mockReturnValue({ rows: [{ ...saved, status: 'pending' }, { ...saved, status: 'needs_attention' }], loaded: true, failed: false });
  await render(<UpdateRequired />);
  expect(screen.getByText(/2 unsent changes/)).toBeTruthy();
  expect(screen.getByText(/Do not uninstall/)).toBeTruthy();
});

it('warns about unsent work without confirming a stale queue during an update', async () => {
  mockRows.mockReturnValue({ rows: [{ created_at: '2026-12-02T12:30:00Z' }], loaded: true, failed: true });
  await render(<UpdateRequired />);
  expect(screen.getByText(/Do not uninstall/)).toBeTruthy();
  expect(screen.getByText(/couldn’t check/i)).toBeTruthy();
  expect(screen.queryByText(/1 unsent change/)).toBeNull();
});
