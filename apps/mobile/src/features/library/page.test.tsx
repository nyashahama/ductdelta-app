import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { BackHandler } from 'react-native';

import { ApiError } from '@/api/errors';
import PageScreen from '@/app/page/[id]';
import { Cache } from '@/offline/cache';
import { prepare } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

let mockCache: Cache;
let mockOnline = false;
const mockFetch = jest.fn();
const mockTurn = jest.fn();
const page = {
  id: 'p2', document_id: 'manual', document_title: 'AR-48', kind: 'wiring' as const, number: 2,
  text: 'Outdoor fan', warnings: ['Disconnect power'], image_url: 'https://example.test/scan',
};

jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ cache: mockCache }) }));
jest.mock('@/offline/network', () => ({ useOnline: () => mockOnline }));
jest.mock('@/auth/session', () => ({ useApi: () => ({ get: mockFetch }) }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('expo-router', () => ({
  useFocusEffect: (fn: () => void) => jest.requireActual('react').useEffect(fn, [fn]),
  useLocalSearchParams: () => ({ id: 'p2' }),
  router: { replace: (...args: unknown[]) => mockTurn(...args) },
}));
jest.mock('react-native-reanimated', () => ({
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: (value: number) => ({ value }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
  FadeIn: { duration: () => undefined },
  View: jest.requireActual('react-native').View,
}));
jest.mock('./ZoomableImage', () => ({
  ZoomableImage: ({ source }: { source: { uri: string } }) => {
    const { Text } = jest.requireActual('react-native');
    return <Text>{source.uri}</Text>;
  },
}));

beforeEach(async () => {
  mockOnline = false;
  mockFetch.mockReset();
  mockTurn.mockReset();
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta('owner_user_id', 'tech');
  await mockCache.putLibrary('tech', 'model', [page], []);
});

function reader() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, networkMode: 'always' } } });
  const open = async () => {
    const view = await render(<QueryClientProvider client={client}><PageScreen /></QueryClientProvider>);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    return view;
  };
  return { client, open };
}

it('closes page detail on Android Back and releases Back to the original screen', async () => {
  const remove = jest.fn();
  const hardware = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove });
  try {
    await reader().open();
    await screen.findByText('Outdoor fan');
    expect(hardware).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Open page detail' }));
    expect(screen.getByText('Page detail')).toBeVisible();
    const back = hardware.mock.calls.find(([name]) => name === 'hardwareBackPress')?.[1];
    await act(() => { expect(back?.({ type: 'hardwareBackPress', timeStamp: 1 })).toBe(true); });
    expect(screen.getByText('Outdoor fan')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Open page detail' })).toBeVisible();
    expect(mockTurn).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledTimes(1);
  } finally {
    hardware.mockRestore();
  }
});

it('reads a newly recovered diagram when the same page is reopened offline within five minutes', async () => {
  const { open } = reader();
  const first = await open();
  expect(await screen.findByText('Showing page text offline.')).toBeVisible();
  expect(screen.getByText('Disconnect power')).toBeVisible();
  await first.unmount();
  await mockCache.setPageImage('p2', 'file:///recovered.png', 32);
  await open();
  expect(await screen.findByText('file:///recovered.png')).toBeVisible();
  expect(screen.getByText('Saved offline')).toBeVisible();
  expect(screen.queryByText('Available offline.')).toBeNull();
  expect(screen.getByText('Disconnect power')).toBeVisible();
  expect(mockFetch).not.toHaveBeenCalled();
});

it('distinguishes saved page text from a saved scan when the signed image is available online', async () => {
  mockOnline = true;
  mockFetch.mockResolvedValue(page);
  await reader().open();
  expect(await screen.findByText(page.image_url)).toBeVisible();
  expect(await screen.findByText('Text saved')).toBeVisible();
  expect(screen.queryByText('Saved to phone')).toBeNull();
});

it('never shows a different page for a citation, even if its reply otherwise looks valid', async () => {
  mockOnline = true;
  mockFetch.mockResolvedValue({ ...page, id: 'other' });
  await reader().open();
  await waitFor(() => expect(mockFetch).toHaveBeenCalled());
  expect(await screen.findByText('Page unavailable')).toBeVisible();
  expect(screen.queryByText(page.image_url)).toBeNull();
});

it.each([429, 503])('keeps warnings and saved text during a temporary %d and retries the scan', async status => {
  mockOnline = true;
  mockFetch.mockRejectedValueOnce(new ApiError(status, null)).mockResolvedValueOnce(page);
  await reader().open();
  expect(await screen.findByText('Outdoor fan')).toBeVisible();
  expect(screen.getByText('Disconnect power')).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Retry scan' }));
  expect(await screen.findByText(page.image_url)).toBeVisible();
  expect(screen.getByText('Disconnect power')).toBeVisible();
  expect(mockFetch).toHaveBeenCalledTimes(2);
});

it.each([403, 404, 410])('drops the saved page, scan and fault links after an authoritative %d', async status => {
  const { open } = reader();
  await mockCache.putLibrary('tech', 'model', [page], [{
    id: 'fault', page_id: 'p2', document_id: 'manual', document_title: 'AR-48', page_number: 2,
    meaning: 'Fan stopped', code: 'E7', probable_causes: [],
  }]);
  await mockCache.setPageImage('p2', 'file:///cached.png', 32);
  const initial = await open();
  expect(await screen.findByText('file:///cached.png')).toBeVisible();
  await initial.unmount();
  mockOnline = true;
  mockFetch.mockRejectedValue(new ApiError(status, null));
  const refused = await open();
  expect(await screen.findByText('Page unavailable')).toBeVisible();
  await refused.unmount();
  mockOnline = false;
  await open();
  expect(await screen.findByText('Page unavailable')).toBeVisible();
  expect(screen.queryByText('file:///cached.png')).toBeNull();
  expect(await mockCache.pageImageBytes()).toBe(0);
  expect(await mockCache.savedFaultCodes('model')).toEqual([]);
});

it('removes every reference to a refused source on Back and keeps the other live matches', async () => {
  const { client, open } = reader();
  const search = ['library', 'fan', 'model', null];
  const earlier = ['library-offline', 'fan', 'model', null, null];
  const result = { page_id: 'p2', document_id: 'manual', document_title: 'AR-48', page_number: 2 };
  const match = { ...result, id: 'c', code: 'E7', meaning: 'Fan stopped', probable_causes: [] };
  const other = { ...match, id: 'other', page_id: 'p1', page_number: 1, code: 'E5' };
  client.setQueryData(search, {
    equipment_model_id: 'model', fault_codes: [match, other],
    hits: [{ ...result, number: 2, kind: 'wiring', snippet: 'Removed page', score: 1 }],
    parts: [{ ...result, id: 'part', part_number: 'F-123', description: 'Fan' }],
  }, { updatedAt: 123 });
  client.setQueryData(earlier, {
    pageParams: [0], pages: [{ faultCodes: [match], parts: [], pages: [page] }],
  });
  mockOnline = true;
  mockFetch.mockRejectedValueOnce(new ApiError(403, null));
  await open();
  expect(await screen.findByText('Page unavailable')).toBeVisible();
  expect(client.getQueryData(search)).toEqual({
    equipment_model_id: 'model', fault_codes: [other], hits: [], parts: [],
  });
  expect(client.getQueryState(search)?.dataUpdatedAt).toBe(123);
  expect(client.getQueryData(earlier)).toBeUndefined();
});

it('turns to the exact next page offline without losing the route back to the job', async () => {
  await mockCache.putLibrary('tech', 'model', [
    page, { ...page, id: 'p3', number: 3 },
    { ...page, id: 'other-1', number: 1, document_id: 'other' },
    { ...page, id: 'other-3', number: 3, document_id: 'other' },
  ], []);
  await reader().open();
  const next = await screen.findByRole('button', { name: 'Next page, page 3' });
  expect(screen.queryByRole('button', { name: /Previous page/ })).toBeNull();
  await fireEvent.press(next);
  expect(mockTurn).toHaveBeenCalledWith({ pathname: '/page/[id]', params: { id: 'p3' } });
  expect(mockFetch).not.toHaveBeenCalled();
});

it('keeps the previous page but never jumps over a missing page', async () => {
  await mockCache.putLibrary('tech', 'model', [
    page, { ...page, id: 'p1', number: 1 }, { ...page, id: 'p4', number: 4 },
  ], []);
  await reader().open();
  const previous = await screen.findByRole('button', { name: 'Previous page, page 1' });
  expect(screen.queryByRole('button', { name: /Next page/ })).toBeNull();
  await fireEvent.press(previous);
  expect(mockTurn).toHaveBeenCalledWith({ pathname: '/page/[id]', params: { id: 'p1' } });
});
