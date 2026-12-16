import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { ManualCoverage } from './ManualCoverage';

const mockPush = jest.fn();
const mockPages = jest.fn();
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/Sheet', () => ({ Sheet: () => null }));
jest.mock('react-native-reanimated', () => ({
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: () => ({ set: jest.fn() }), useReducedMotion: () => true, useAnimatedStyle: () => ({}),
}));
jest.mock('expo-router', () => ({ router: { push: (...args: unknown[]) => mockPush(...args) } }));
jest.mock('@/offline/network', () => ({ useOnline: () => false }));
jest.mock('@/offline/pageImages', () => ({ localPageImages: () => new Set(['saved']) }));
jest.mock('@/offline/DataProvider', () => ({
  useData: () => ({ cache: {
    listSavedPages: mockPages,
    pagesWithoutImages: async (ids: string[], exists: (uri: string) => boolean) => ids.filter(id => !exists(id)),
  } }),
}));

async function openJob() {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  await render(<QueryClientProvider client={client}>
    <ManualCoverage model="family" id="unit" jobId="call" />
  </QueryClientProvider>);
}

it.each([
  [['saved'], 'Page scans saved'],
  [['lost'], 'Text only offline'],
  [['saved', 'lost'], 'Some page scans saved'],
] as const)('opens the actual saved copy without directing the technician to reconnect to read it (%s)', async (ids, state) => {
  mockPages.mockResolvedValueOnce(ids.map(id => ({ id, has_scan: true })));
  await openJob();
  const row = await screen.findByLabelText(new RegExp(state + '.*Open saved pages', 'i'));
  expect(mockPages).toHaveBeenCalledWith('family');
  await fireEvent.press(row);
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/manual/[id]', params: { id: 'unit', jobId: 'call' } });
});

it('requires a connection when nothing has been saved', async () => {
  mockPages.mockResolvedValueOnce([]);
  await openJob();
  expect(await screen.findByLabelText(/No pages saved.*Reconnect to download/)).toBeOnTheScreen();
  expect(screen.queryByText(/Open saved pages/)).toBeNull();
});
