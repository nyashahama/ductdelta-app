import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ComponentProps } from 'react';

import { Cache } from '@/offline/cache';
import { prepare } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { LibraryContent } from './LibraryContent';

let mockCache: Cache;
const mockOpen = jest.fn();

jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ cache: mockCache }) }));
jest.mock('@/offline/network', () => ({ useOnline: () => true }));
jest.mock('@/auth/session', () => ({ useApi: () => ({}) }));
jest.mock('@/ui/Sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => visible ? children : null,
}));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/Photo', () => ({ Photo: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockOpen(...args) },
  useFocusEffect: (fn: () => void) => jest.requireActual('react').useEffect(fn, [fn]),
}));
jest.mock('react-native-reanimated', () => ({
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: (value: number) => ({ value }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
}));

it.each(['partial', 'full'])('opens saved text and offers retry when a manual download is %s', async data => {
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta('owner_user_id', 'tech');
  const page = { document_id: 'manual', document_title: 'Outdoor unit', kind: 'wiring' as const, text: 'Disconnect', warnings: [], image_url: '' };
  await mockCache.putLibrary('tech', 'model', [{ ...page, id: 'w1', number: 1 }, { ...page, id: 'w2', number: 2 }], []);
  await mockCache.setPageImage('w1', 'file:///scan', 50);
  const refetch = jest.fn();
  const download = { data, refetch } as unknown as ComponentProps<typeof LibraryContent>['download'];
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  await render(
    <QueryClientProvider client={client}>
      <LibraryContent fixedModel={{ id: 'model', label: 'Outdoor unit' }} download={download} />
    </QueryClientProvider>,
  );
  expect(await screen.findByText('Available offline')).toBeVisible();
  expect(screen.queryByText('Saved')).toBeNull();
  expect(screen.getByText(data === 'full' ? 'Offline storage for manuals is full' : 'Some diagrams need a connection')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Wiring, page 1' })).toBeEnabled();
  await fireEvent.press(screen.getByRole('button', { name: 'Wiring, page 2, text only offline' }));
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/page/[id]', params: { id: 'w2' } });
  await fireEvent.press(screen.getByRole('button', { name: 'Retry download' }));
  expect(refetch).toHaveBeenCalledTimes(1);
});

it('opens the numbered page from the chosen manual without mounting both books', async () => {
  mockOpen.mockClear();
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta('owner_user_id', 'tech');
  const pages = ['Service manual', 'Wiring supplement'].flatMap((title, book) =>
    Array.from({ length: 30 }, (_, i) => ({
      id: `${book}-${i + 1}`, document_id: `book${book}`, document_title: title,
      number: i + 1, kind: 'wiring' as const, text: 'Diagram', warnings: [], image_url: '',
    })),
  ).filter(page => page.id !== '1-29');
  await mockCache.putLibrary('tech', 'model', pages, []);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  await render(
    <QueryClientProvider client={client}>
      <LibraryContent fixedModel={{ id: 'model', label: 'Outdoor unit' }} />
    </QueryClientProvider>,
  );
  expect(await screen.findByText('Available offline')).toBeVisible();
  expect(screen.queryAllByRole('button', { name: /Wiring, page 30/ })).toHaveLength(0);
  await fireEvent.press(screen.getByRole('button', { name: '2 manuals' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Wiring supplement, 29 pages' }));
  expect(screen.getByRole('button', { name: /Wiring, page 1, Wiring supplement/ })).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Go to page' }));
  const field = screen.getByLabelText('Page number');
  await fireEvent.changeText(field, '29');
  await fireEvent.press(screen.getByRole('button', { name: 'Open page' }));
  expect(screen.getByText('Page 29 is not saved in this manual.')).toBeVisible();
  expect(mockOpen).not.toHaveBeenCalled();
  await fireEvent.changeText(field, '30');
  await fireEvent.press(screen.getByRole('button', { name: 'Open page' }));
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/page/[id]', params: { id: '1-30' } });
});
