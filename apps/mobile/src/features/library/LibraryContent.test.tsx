import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ComponentProps } from 'react';
import { Linking } from 'react-native';

import { ApiError, ContractError } from '@/api/errors';
import type { LibrarySearch } from '@/api/schemas';
import { Cache } from '@/offline/cache';
import { prepare } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { LibraryContent } from './LibraryContent';
import { ManualHelp } from './ManualHelp';

let mockCache: Cache;
let mockOnline = true;
let mockTyping = false;
let mockRole = 'tech';
beforeEach(() => {
  // Advance the search debounce and FlatList batches inside the renderer.
  jest.useFakeTimers();
  mockRole = 'tech';
  mockOnline = true;
  mockTyping = false;
  mockOpen.mockClear();
  mockParams.mockClear();
  mockHasManuals.mockReset().mockResolvedValue(true);
  mockContact.mockReset().mockResolvedValue({});
  mockSearch.mockReset().mockResolvedValue({ fault_codes: [], hits: [], parts: [] });
});
afterEach(() => { jest.useRealTimers(); });
const mockOpen = jest.fn();
const mockParams = jest.fn();
const mockHasManuals = jest.fn<Promise<boolean>, []>();
const mockContact = jest.fn();
const mockModels = jest.fn();
const mockSearch = jest.fn<Promise<LibrarySearch>, []>();

jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ cache: mockCache }) }));
jest.mock('@/offline/network', () => ({ useOnline: () => mockOnline }));
jest.mock('@/ui/useKeyboardOpen', () => ({ useKeyboardOpen: () => mockTyping }));
jest.mock('@/auth/session', () => ({ useApi: () => ({}), useSignedIn: () => ({ user: { role: mockRole } }) }));
jest.mock('@/config', () => ({ apiBaseUrl: 'https://mobile.example.test' }));
jest.mock('@/api/endpoints', () => ({
  hasCompanyManuals: () => mockHasManuals(),
  getManualContact: () => mockContact(),
  searchLibrary: () => mockSearch(),
  searchModels: (_api: unknown, value: string) => mockModels(value),
}));
jest.mock('@/ui/Sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => visible ? children : null,
}));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/Photo', () => ({ Photo: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockOpen(...args), setParams: (p: unknown) => mockParams(p) },
  useFocusEffect: (fn: () => void) => jest.requireActual('react').useEffect(fn, [fn]),
}));
jest.mock('react-native-reanimated', () => ({
  View: jest.requireActual('react-native').View,
  FadeIn: { duration: () => undefined },
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: (value: number) => ({ value }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
}));

it.each([
  ['partial', 'Some diagrams need a connection'],
  ['full', 'Offline storage for manuals is full'],
  ['withdrawn', 'Some pages were unavailable'],
])('opens saved text and offers retry when a manual download is %s', async (data, title) => {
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
  expect(screen.getByText(title)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Wiring, page 1' })).toBeEnabled();
  await fireEvent.press(screen.getByRole('button', { name: 'Wiring, page 2, text only offline' }));
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/page/[id]', params: { id: 'w2' } });
  await fireEvent.press(screen.getByRole('button', { name: 'Retry download' }));
  expect(refetch).toHaveBeenCalledTimes(1);
});

it.each([0, 1, 3, 4])('keeps other saved manuals reachable offline when the current model has %i pages', async count => {
  mockOnline = false;
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta('owner_user_id', 'tech');
  const page = { document_id: 'manual', document_title: 'Outdoor unit', kind: 'wiring' as const, warnings: [], image_url: '', text: 'Power' };
  if (count) await mockCache.putLibrary('tech', 'current', Array.from({ length: count }, (_, i) =>
    ({ ...page, id: 'page' + i, number: i + 1 })), []);
  await mockCache.putLibrary('tech', 'other', [
    { ...page, id: 'saved', document_id: 'other-book', document_title: 'Indoor unit', number: 4 },
  ], []);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, networkMode: 'always' } } });
  // Returning from the equipment page can start with a warm model query.
  if (count > 3) client.setQueryData(['library-saved', 'current'], await mockCache.listSavedPages('current'));
  const library = (savedOnly: boolean) => <QueryClientProvider client={client}>
    <LibraryContent key={String(savedOnly)} savedOnly={savedOnly} todaysModels={[{ id: 'current', label: 'Outdoor unit' }]} />
  </QueryClientProvider>;
  const view = await render(library(false));
  if (count > 3) {
    await screen.findByText('For this visit');
    await fireEvent.press(screen.getByRole('button', { name: 'Outdoor unit' }));
    expect(await screen.findByText('Available offline')).toBeVisible();
  }
  const all = await screen.findByRole('button', { name: 'View saved pages' });
  if (!count) expect(screen.getByText('No saved pages for this model')).toBeVisible();
  expect(screen.queryByText('Indoor unit')).toBeNull();
  await fireEvent.press(all);
  expect(mockParams).toHaveBeenCalledWith({ saved: '1' });
  await view.rerender(library(true));
  await fireEvent.press(await screen.findByRole('button', { name: /^Wiring, page 4/ }));
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/page/[id]', params: { id: 'saved' } });
});

it('opens the numbered page from the chosen manual without mounting both books', async () => {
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

it('offers an exact saved part before a fault mentioning it and opens the page even when its text lacks the number', async () => {
  mockOnline = false;
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta('owner_user_id', 'tech');
  const manual = { document_id: 'm', document_title: 'AR-48' };
  await mockCache.putLibrary('tech', 'model', [{
    ...manual, id: 'catalogue', number: 6, kind: 'parts', text: 'Components', warnings: [], image_url: '',
  }, {
    ...manual, id: 'alarms', number: 3, kind: 'fault_table', text: 'Faults', warnings: [], image_url: '',
  }], [{
    ...manual, id: 'fault', page_id: 'alarms', page_number: 3, code: '7',
    meaning: 'Inlet sensor fault (003-420)', probable_causes: [],
  }], [{
    ...manual, id: 'inlet', page_id: 'catalogue', page_number: 6, part_number: '003-420', description: 'Inlet sensor',
  }]);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, networkMode: 'always' } } });
  await render(
    <QueryClientProvider client={client}>
      <LibraryContent todaysModels={[{ id: 'model', label: 'Aurora Comfort AR-48' }]} />
    </QueryClientProvider>
  );
  await fireEvent.changeText(screen.getByTestId('library-search'), '003-420');
  expect(await screen.findByRole('button', { name: '003-420, AR-48, page 6, Inlet sensor' })).toBeVisible();
  expect(screen.getByText('Inlet sensor')).toBeVisible();
  const matches = screen.getAllByRole('button', { name: /^(003-420,|Fault code 7:)/ });
  expect(matches).toHaveLength(2);
  await fireEvent.press(matches[0]!);
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/page/[id]', params: { id: 'catalogue' } });
});

it('keeps a saved fault actionable above the keyboard and restores its details when typing ends', async () => {
  mockOnline = false;
  mockTyping = true;
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta('owner_user_id', 'tech');
  const manual = { document_id: 'm', document_title: 'AR-48' };
  await mockCache.putLibrary('tech', 'model', [{
    ...manual, id: 'p', number: 3, kind: 'fault_table', text: 'Faults', warnings: [], image_url: '',
  }], [{
    ...manual, id: 'code', page_id: 'p', page_number: 3, code: 'E7', meaning: 'Outdoor fan overload',
    probable_causes: ['Fan motor'],
  }]);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, networkMode: 'always' } } });
  const library = () => (
    <QueryClientProvider client={client}>
      <LibraryContent todaysModels={[{ id: 'model', label: 'Aurora Comfort AR-48' }]} />
    </QueryClientProvider>
  );
  const view = await render(library());
  await fireEvent.changeText(screen.getByTestId('library-search'), 'E7');
  const code = await screen.findByRole('button', { name: 'Fault code E7: Outdoor fan overload, AR-48, page 3' });
  expect(screen.getByText('1 saved match')).toBeVisible();
  expect(screen.queryByText('Likely: Fan motor')).toBeNull();
  await fireEvent.press(code);
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/page/[id]', params: { id: 'p' } });
  mockTyping = false;
  await view.rerender(library());
  expect(screen.getByText('1 saved match')).toBeVisible();
  expect(screen.getByText('Likely: Fan motor')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Fault code E7: Outdoor fan overload, AR-48, page 3, Likely: Fan motor' })).toBeVisible();
  expect(screen.getByText('Aurora Comfort AR-48')).toBeVisible();
});

it('narrows the selected model to wiring and offers a way out of an empty filter while offline', async () => {
  mockOnline = false;
  const store = await prepare(nodeDatabase());
  mockCache = new Cache(store, 'tech');
  await mockCache.putMeta('owner_user_id', 'tech');
  const saved = { document_id: 'manual', document_title: 'Service manual', warnings: [], image_url: '', text: 'Fan motor' };
  await mockCache.putLibrary('tech', 'unit', [
    { ...saved, id: 'circuit', number: 5, kind: 'wiring' },
    { ...saved, id: 'values', number: 1, kind: 'spec' },
  ], []);
  await mockCache.putLibrary('tech', 'other', [{ ...saved, id: 'wrong', number: 6, kind: 'wiring' }], []);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, networkMode: 'always' } } });
  await render(<QueryClientProvider client={client}>
    <LibraryContent fixedModel={{ id: 'unit', label: 'Outdoor unit' }} />
  </QueryClientProvider>);
  const choose = async (label: string) => {
    await fireEvent.press(screen.getByTestId('page-type-filter'));
    await fireEvent.press(screen.getByRole('button', { name: label }));
  };
  await fireEvent.changeText(screen.getByTestId('library-search'), 'fan');
  expect(await screen.findByText('2 saved matches')).toBeVisible();
  await choose('Wiring');
  expect(await screen.findByText('1 saved match')).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Service manual, page 5' }));
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/page/[id]', params: { id: 'circuit' } });
  await choose('Parts');
  expect(await screen.findByText('No saved matches')).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Show all page types' }));
  expect(await screen.findByText('2 saved matches')).toBeVisible();
  expect(screen.getByTestId('library-search')).toHaveDisplayValue('fan');
});

it('keeps a manual with an unconfirmed model hidden and checks the same model again', async () => {
  mockSearch.mockRejectedValueOnce(new ContractError('/v1/library/search', 'model mismatch'));
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta('owner_user_id', 'tech');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await render(<QueryClientProvider client={client}>
    <LibraryContent fixedModel={{ id: 'current', label: 'Outdoor unit' }} />
  </QueryClientProvider>);
  await fireEvent.changeText(screen.getByTestId('library-search'), 'E7');
  expect(await screen.findByText(/Could not verify the manual for this model/)).toBeVisible();
  expect(screen.queryByText('No matching pages')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Retry online search' }));
  expect(await screen.findByText('No matching pages')).toBeVisible();
  expect(screen.getByTestId('library-search')).toHaveDisplayValue('E7');
});

const rooftop = { id: 'ar', manufacturer: 'Aurora Comfort', family: 'AR-48', kind: 'rooftop' };

async function openModelFilter() {
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta('owner_user_id', 'tech');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, networkMode: 'always' } } });
  await render(<QueryClientProvider client={client}><LibraryContent /></QueryClientProvider>);
  await fireEvent.press(screen.getByRole('button', { name: 'Filter by model' }));
  return screen.getByPlaceholderText('Search by manufacturer or model');
}

it('removes the previous model as soon as the technician edits or clears the search', async () => {
  mockModels.mockReset().mockResolvedValueOnce({ items: [rooftop] })
    .mockResolvedValueOnce({ items: [{ ...rooftop, id: 'west', manufacturer: 'West', family: 'WT' }] });
  const field = await openModelFilter();
  await fireEvent.changeText(field, 'Aurora');
  expect(await screen.findByText('Aurora Comfort AR-48')).toBeVisible();
  await fireEvent.changeText(field, 'West');
  expect(screen.queryByText('Aurora Comfort AR-48')).toBeNull();
  expect(await screen.findByText('West WT')).toBeVisible();
  await fireEvent.changeText(field, '');
  expect(screen.queryByText('West WT')).toBeNull();
  expect(mockModels.mock.calls).toEqual([['Aurora'], ['West']]);
});

it('retries an unavailable catalogue without retyping the label and applies the match', async () => {
  mockModels.mockReset().mockRejectedValueOnce(new ApiError(503, null)).mockResolvedValueOnce({ items: [rooftop] });
  const field = await openModelFilter();
  await fireEvent.changeText(field, 'Aurora Comfort AR-48');
  await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }));
  await fireEvent.press(await screen.findByText('Aurora Comfort AR-48'));
  expect(screen.getByRole('button', { name: 'Aurora Comfort AR-48', selected: true })).toBeVisible();
  expect(mockModels.mock.calls).toEqual([['Aurora Comfort AR-48'], ['Aurora Comfort AR-48']]);
});

async function searchLongLibrary() {
  mockOnline = false;
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta('owner_user_id', 'tech');
  const page = { kind: 'wiring' as const, text: 'Fan wiring', warnings: [], image_url: '' };
  const first = Array.from({ length: 21 }, (_, i) => ({
    ...page, document_id: 'a', document_title: 'Service manual', id: 'page' + i, number: i + 1,
  }));
  await mockCache.putLibrary('tech', 'unit', first, []);
  await mockCache.putLibrary('tech', 'other', [
    { ...page, document_id: 'b', document_title: 'Wiring supplement', id: 'extra', number: 5 },
  ], []);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, networkMode: 'always', retry: false } } });
  const library = () => (
    <QueryClientProvider client={client}>
      <LibraryContent todaysModels={[{ id: 'unit', label: 'Outdoor unit' }]} />
    </QueryClientProvider>
  );
  const view = await render(library());
  await fireEvent.changeText(screen.getByTestId('library-search'), 'fan');
  return () => view.rerender(library());
}

it('keeps a refused page out of a late search response and shows the other matches', async () => {
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta('owner_user_id', 'tech');
  const pending = Promise.withResolvers<LibrarySearch>();
  mockSearch.mockReturnValueOnce(pending.promise);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  await render(<QueryClientProvider client={client}><LibraryContent /></QueryClientProvider>);
  const lookup = screen.getByTestId('library-search');
  await fireEvent.changeText(lookup, 'fan');
  await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(1));
  await mockCache.forgetPage('withdrawn');
  const code = {
    id: 'blocked', document_id: 'manual', document_title: 'AR-48', page_number: 2, page_id: 'withdrawn',
    code: 'E7', meaning: 'Fan stopped', probable_causes: [],
  };
  const allowed = { ...code, id: 'other', page_id: 'other', page_number: 1, code: 'E5' };
  pending.resolve({ hits: [], parts: [], fault_codes: [code, allowed] });
  expect(await screen.findByRole('button', { name: /^Fault code E5/ })).toBeVisible();
  expect(screen.queryByRole('button', { name: /^Fault code E7/ })).toBeNull();
  expect(screen.getByText('1 match')).toBeVisible();
});

it('keeps a refused manual search hidden through signal loss until the same search succeeds', async () => {
  const refresh = await searchLongLibrary();
  expect(await screen.findByText('20+ saved matches')).toBeVisible();
  mockSearch.mockRejectedValueOnce(new ApiError(403, { code: 'forbidden' }));
  mockOnline = true;
  await refresh();
  const reason = /Your role does not allow this/;
  expect(await screen.findByText(reason)).toBeVisible();
  expect(screen.queryByText(/saved matches/)).toBeNull();
  mockOnline = false;
  await refresh();
  expect(screen.queryByText(/saved matches/)).toBeNull();
  expect(screen.getByText(reason)).toBeVisible();
  await fireEvent.changeText(screen.getByTestId('library-search'), 'wiring');
  expect(await screen.findByText('20+ saved matches')).toBeVisible();
  await fireEvent.changeText(screen.getByTestId('library-search'), 'FAN');
  expect(await screen.findByText(reason)).toBeVisible();
  expect(screen.queryByText(/saved matches/)).toBeNull();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof mockSearch>>>();
  mockSearch.mockReturnValueOnce(pending.promise);
  mockOnline = true;
  await refresh();
  expect(await screen.findByText('Checking access')).toBeVisible();
  expect(screen.queryByText(reason)).toBeNull();
  expect(screen.queryByText(/saved matches/)).toBeNull();
  pending.resolve({ hits: [], parts: [], fault_codes: [] });
  expect(await screen.findByText('No matching pages')).toBeVisible();
  mockOnline = false;
  await refresh();
  expect(await screen.findByText('20+ saved matches')).toBeVisible();
});

it('lets the technician retry later results without losing the first twenty or the search', async () => {
  await searchLongLibrary();
  expect(await screen.findByText('20+ saved matches')).toBeVisible();
  jest.spyOn(mockCache, 'searchOffline').mockRejectedValueOnce(new Error('Temporary problem'));
  await fireEvent.press(screen.getByRole('button', { name: 'More saved matches' }));
  const retry = await screen.findByRole('button', { name: 'Retry more matches' });
  expect(screen.getByRole('button', { name: 'Service manual, page 1' })).toBeVisible();
  await fireEvent.press(retry);
  expect(await screen.findByText('22 saved matches')).toBeVisible();
  expect(screen.queryByText('More saved matches')).toBeNull();
  expect(screen.getByTestId('library-search')).toHaveDisplayValue('fan');
});

it('finds a later manual outside the latest job and keeps it selected across reconnect', async () => {
  const refresh = await searchLongLibrary();
  expect(await screen.findByText('20+ saved matches')).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Manual' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Wiring supplement, 1 page' }));
  expect(await screen.findByText('1 saved match')).toBeVisible();
  mockRole = 'tech';
  mockOnline = true;
  await refresh();
  expect(screen.getByText('1 saved match')).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Wiring supplement, page 5' }));
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/page/[id]', params: { id: 'extra' } });
  mockOnline = false;
  await refresh();
  await fireEvent.press(screen.getByRole('button', { name: 'Clear manual filter' }));
  expect(await screen.findByText('20+ saved matches')).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Outdoor unit' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'More saved matches' }));
  expect(await screen.findByText('21 saved matches')).toBeVisible();
  expect(screen.queryByText('Manual')).toBeNull();
});

it('opens a one-character fault code on the requested model online and from a saved manual', async () => {
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta('owner_user_id', 'tech');
  const code = {
    id: 'code', document_id: 'doc', document_title: 'Walkair WT', page_id: 'alarm', page_number: 22,
    code: '7', meaning: 'Sensor fault', probable_causes: [],
  };
  await mockCache.putLibrary('tech', 'model', [{
    id: 'alarm', document_id: 'doc', document_title: 'Walkair WT',
    number: 22, text: 'Alarms', image_url: '', warnings: [], kind: 'fault_table',
  }], [code]);
  mockSearch.mockResolvedValueOnce({ hits: [], parts: [], fault_codes: [code], equipment_model_id: 'model' });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const manual = () => <QueryClientProvider client={client}>
    <LibraryContent fixedModel={{ id: 'model', label: 'Walkair WT' }} />
  </QueryClientProvider>;
  const view = await render(manual());
  await fireEvent.changeText(screen.getByTestId('library-search'), '7');
  expect(await screen.findByText('1 match')).toBeVisible();
  mockOnline = false;
  await view.rerender(manual());
  expect(await screen.findByText('1 saved match')).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Fault code 7: Sensor fault, Walkair WT, page 22' }));
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/page/[id]', params: { id: 'alarm' } });
});

it.each(['tech', 'lead', 'admin'])('offers appropriate help for an empty library or search as %s', async role => {
  mockRole = role;
  mockHasManuals.mockResolvedValue(false);
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta('owner_user_id', 'tech');
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, networkMode: 'always' } } });
  const library = () => <QueryClientProvider client={client}><LibraryContent /></QueryClientProvider>;
  const view = await render(library());
  const uploader = () => screen.queryByRole('button', { name: 'Upload manual on web' });
  expect(await screen.findByText('Your team hasn’t added any manuals yet')).toBeVisible();
  expect(!!uploader()).toBe(role !== 'tech');
  await fireEvent.changeText(screen.getByTestId('library-search'), 'missing blower code');
  expect(await screen.findByText('Your team hasn’t added any manuals yet')).toBeVisible();
  if (role === 'tech') {
    expect(screen.getByText(/Ask your lead to add/)).toBeVisible();
    expect(uploader()).toBeNull();
  } else {
    expect(mockContact).not.toHaveBeenCalled();
    const open = jest.spyOn(Linking, 'openURL').mockRejectedValueOnce(new Error('No browser')).mockResolvedValueOnce(undefined);
    try {
      await fireEvent.press(screen.getByRole('button', { name: 'Upload manual on web' }));
      expect(open).toHaveBeenCalledWith('https://mobile.example.test/admin/documents/new');
      expect(screen.getByText(/Open Manuals/)).toBeVisible();
      await fireEvent.press(screen.getByRole('button', { name: 'Upload manual on web' }));
      expect(screen.queryByText(/Open Manuals/)).toBeNull();
    } finally { open.mockRestore(); }
  }
  mockOnline = false;
  await view.rerender(library());
  expect(await screen.findByText('No saved matches')).toBeVisible();
  expect(uploader()).toBeNull();
  expect(screen.queryByText(/Ask your lead to add/)).toBeNull();
});

it('names the company contact without losing the warning or retaining an offline referral', async () => {
  mockContact.mockResolvedValue({ name: 'River Lee', role: 'lead' });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, networkMode: 'always' } } });
  const view = (warning: boolean) => <QueryClientProvider client={client}><ManualHelp warning={warning} /></QueryClientProvider>;
  const help = await render(view(true));
  expect(await screen.findByText(/Suggested checks are unverified. Ask River Lee to add the manual/)).toBeVisible();
  await help.rerender(view(false));
  expect(screen.getByText(/Ask River Lee to add a missing manual/)).toBeVisible();
  mockOnline = false;
  await help.rerender(view(true));
  expect(screen.queryByText(/River Lee/)).toBeNull();
  expect(screen.getByText(/Suggested checks are unverified. Ask your lead/)).toBeVisible();
});

it('keeps manual help available if the contact service is unavailable', async () => {
  mockContact.mockRejectedValue(new Error('offline'));
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  await render(<QueryClientProvider client={client}><ManualHelp /></QueryClientProvider>);
  await waitFor(() => expect(mockContact).toHaveBeenCalledTimes(1));
  expect(screen.getByText(/Ask your lead to add/)).toBeVisible();
});

it('keeps a real search miss separate from a failed company inventory check', async () => {
  mockHasManuals.mockRejectedValue(new Error('offline'));
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await render(<QueryClientProvider client={client}><LibraryContent /></QueryClientProvider>);
  await fireEvent.changeText(screen.getByTestId('library-search'), 'E7');
  expect(await screen.findByText('No matching pages')).toBeVisible();
  expect(mockHasManuals).toHaveBeenCalled();
  expect(screen.queryByText('Your team hasn’t added any manuals yet')).toBeNull();
});
