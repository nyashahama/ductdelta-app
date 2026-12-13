import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import { ApiError, NetworkError } from '@/api/errors';

import { DirectoryResults } from './DirectoryResults';

let mockOnline = false;
jest.mock('@/auth/session', () => ({ useSignedIn: () => ({ user: { id: 'tech' } }) }));
jest.mock('@/offline/network', () => ({ useOnline: () => mockOnline }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('react-native-reanimated', () => ({
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: (value: number) => ({ value }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
}));

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

const saved = Array.from({ length: 76 }, (_, index) => ({ id: 'Saved ' + (index + 1) }));

async function openDirectory(name: 'assets' | 'sites') {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, networkMode: 'always' } } });
  const readSaved = jest.fn(async (term: string) => ({
    items: saved.filter(item => item.id.includes(term)), _offline: { savedAt: '2026-12-12T12:30:00Z' },
  }));
  const fetchPage = jest.fn().mockRejectedValueOnce(new NetworkError('unavailable'))
    .mockResolvedValue({ items: [{ id: 'Live' }] });
  const directory = (search: string) => <QueryClientProvider client={client}>
    <DirectoryResults name={name} visible search={search} fetchPage={fetchPage}
      readSaved={readSaved} remember={async () => undefined} render={item => <Text>{item.id}</Text>} />
  </QueryClientProvider>;
  const view = await render(directory(''));
  expect(await screen.findByText('Saved 1')).toBeVisible();
  return { readSaved, fetchPage, search: (term: string) => view.rerender(directory(term)) };
}

it('shows saved units in batches and finds a serial beyond the first batch', async () => {
  mockOnline = false;
  const { readSaved, fetchPage, search } = await openDirectory('assets');
  expect(screen.queryByText('Saved 76')).toBeNull();
  await search('76');
  expect(await screen.findByText('Saved 76')).toBeVisible();
  expect(screen.getByRole('header', { name: 'Offline · Saved units' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Retry full list' })).toBeNull();
  expect(screen.queryByText('Saved 1')).toBeNull();
  await search('');
  expect(await screen.findByText('Saved 1')).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'More units' }));
  expect(screen.getByText('Saved 76')).toBeVisible();
  expect(screen.queryByText('More units')).toBeNull();
  expect(readSaved.mock.calls).toEqual([[''], ['76'], ['']]);
  expect(fetchPage).not.toHaveBeenCalled();
  await search('Saved');
  expect(await screen.findByText('Saved 1')).toBeVisible();
  expect(screen.queryByText('Saved 76')).toBeNull();
});

it('can browse saved sites during an outage then retry the live list', async () => {
  mockOnline = true;
  const { readSaved } = await openDirectory('sites');
  expect(screen.queryByText('Saved 76')).toBeNull();
  // A screen reader should encounter recovery before a long list of saved sites.
  expect(screen.getAllByRole('button')[0]).toBe(screen.getByRole('button', { name: 'Retry full list' }));
  expect(screen.getByRole('header', { name: 'Saved sites' })).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'More sites' }));
  expect(screen.getByText('Saved 76')).toBeVisible();
  expect(readSaved).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Retry full list' }));
  expect(await screen.findByText('Live')).toBeVisible();
  expect(screen.queryByText('Saved 1')).toBeNull();
  expect(screen.queryByText('Retry full list')).toBeNull();
  expect(screen.queryByRole('header', { name: 'Saved sites' })).toBeNull();
});

it.each(['assets', 'sites'] as const)('refreshes a repeated %s search before offering the previous address', async name => {
  mockOnline = true;
  const { fetchPage, search } = await openDirectory(name);
  fetchPage.mockResolvedValueOnce({ items: [{ id: 'West entrance' }] });
  await search('North');
  expect(await screen.findByText('West entrance')).toBeVisible();
  await search('South');
  expect(await screen.findByText('Live')).toBeVisible();
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  fetchPage.mockImplementationOnce(async () => {
    await waiting;
    return { items: [{ id: 'East entrance' }] };
  });
  await search('North');
  await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(4));
  expect(screen.queryByText('West entrance')).toBeNull();
  expect(screen.queryByText('Live')).toBeNull();
  finish();
  expect(await screen.findByText('East entrance')).toBeVisible();
});

it('rereads saved matches after a site changes on the phone', async () => {
  mockOnline = false;
  const { readSaved, search } = await openDirectory('sites');
  await search('76');
  expect(await screen.findByText('Saved 76')).toBeVisible();
  readSaved.mockResolvedValueOnce({ items: [{ id: 'New site' }], _offline: { savedAt: '2026-12-13T05:00:00Z' } });
  await search('');
  expect(await screen.findByText('New site')).toBeVisible();
  expect(screen.queryByText('Saved 1')).toBeNull();
});

it.each(['assets', 'sites'] as const)('keeps a refused %s directory hidden offline until a successful reply', async name => {
  mockOnline = true;
  const { fetchPage, readSaved, search } = await openDirectory(name);
  const denied = new ApiError(403, { code: 'forbidden' });
  fetchPage.mockRejectedValueOnce(denied);
  await fireEvent.press(screen.getByRole('button', { name: 'Retry full list' }));
  expect(await screen.findByText(/Your role does not allow this/)).toBeVisible();
  expect(screen.queryByText('Saved 1')).toBeNull();
  mockOnline = false;
  await search('');
  await search('76');
  expect(await screen.findByText(/Your role does not allow this/)).toBeVisible();
  expect(screen.queryByText('Saved 76')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(readSaved).toHaveBeenCalledTimes(1);

  fetchPage.mockRejectedValueOnce(new NetworkError('Dropped'));
  mockOnline = true;
  await search('76');
  const retry = await screen.findByRole('button', { name: 'Try again' });
  expect(screen.queryByText('Saved 76')).toBeNull();
  expect(readSaved).toHaveBeenCalledTimes(1);
  await fireEvent.press(retry);
  expect(await screen.findByText('Live')).toBeVisible();
  mockOnline = false;
  await search('76');
  expect(await screen.findByText('Saved 76')).toBeVisible();
});
