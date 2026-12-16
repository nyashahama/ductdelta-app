import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { Dimensions, View } from 'react-native';

import Me from '@/app/(tabs)/me';
import Drafts from '@/app/profile/drafts';
import SignOut from '@/app/profile/sign-out';
import Attention from '@/app/sync/attention';
import SyncStatus from '@/app/sync/index';
import UpdateRequired from '@/app/update';
import type { DraftSummary } from '@/offline/draftIndex';

import { SyncBanner, useDaySync, VisitConnection } from './SyncBanner';

const mockToast = jest.fn();
const mockCopy = jest.fn();
const mockOpen = jest.fn();
const mockSync = jest.fn();
const mockLeave = jest.fn();
jest.mock('@/ui/Feedback', () => ({ ...jest.requireActual('@/ui/Feedback'), useToast: () => mockToast }));
jest.mock('expo-clipboard', () => ({ setStringAsync: (message: string) => mockCopy(message) }));

const mockLabel = jest.fn();
const mockVisitPhoto = jest.fn();
const mockPhotoApi = { readPhoto: jest.fn() };
jest.mock('react-native-gesture-handler', () => ({ GestureHandlerRootView: jest.requireActual('react-native').View }));
jest.mock('@/features/library/ZoomableImage', () => {
  const { Image } = jest.requireActual('react-native');
  return { ZoomableImage: ({ source, label }: { source: { uri: string }; label: string }) =>
    <Image accessibilityLabel={label} testID="review-preview" source={source} /> };
});
const mockOutbox = { visitPhoto: mockVisitPhoto, refusedLabel: mockLabel, retry: jest.fn() };
jest.mock('@/offline/files', () => ({ fileExists: () => true, previewUri: (file: string) => file }));
jest.mock('@/features/assets/NameplatePhoto', () => ({
  NameplatePhoto: ({ uri }: { uri: string }) => {
    const { View } = jest.requireActual('react-native');
    return uri === 'file:///pending/scan' ? <View accessibilityLabel="Check the saved photo" /> : null;
  },
}));
const mockRetry = jest.fn();
const mockRows = jest.fn();
const mockEngine = { refreshCounts: jest.fn(async () => false), trigger: jest.fn() };
const mockDraftCount = jest.fn();
const mockSiteDrafts = jest.fn();
const mockVisits = jest.fn();
jest.mock('@/features/jobs/jobSearch', () => ({ savedVisits: () => mockVisits() }));
const mockDrafts = jest.fn();
jest.mock('@/offline/draftIndex', () => ({ readDraftIndex: () => mockDrafts() }));
jest.mock('@/offline/useOutbox', () => ({ useOutboxRows: () => mockRows() }));
const mockOnline = jest.fn();
jest.mock('@/offline/network', () => ({ useOnline: () => mockOnline(), onlineNow: () => mockOnline() }));
jest.mock('@/offline/DataProvider', () => ({
  useData: () => ({ outbox: mockOutbox, engine: mockEngine, cache: { pageCount: async () => 2, draftCount: () => mockDraftCount(), siteDrafts: () => mockSiteDrafts() } }),
  useSyncState: () => mockSync(),
}));
jest.mock('@/auth/session', () => ({
  useSignedIn: () => ({ user: { id: 'tech', name: 'Tech', role: 'tech' }, tenant: { name: 'Field service' } }), useSession: () => ({ api: mockPhotoApi, signOut: mockLeave }),
}));
const mockChange = jest.fn();
const mockDismissTo = jest.fn();
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({ useFocusEffect: jest.requireActual('react').useEffect, useIsFocused: () => true, useLocalSearchParams: () => ({ change: mockChange() }), router: { replace: (path: string) => mockReplace(path), push: (target: unknown) => mockOpen(target), dismissTo: (target: unknown) => mockDismissTo(target) } }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => ({
  View: jest.requireActual('react-native').View,
  FadeIn: { duration: () => undefined },
  FadeOut: { duration: () => undefined },
  LinearTransition: { reduceMotion: () => undefined },
  ReduceMotion: { System: 'system' },
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: (value: number) => ({ value }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
}));

// Local reads should not keep a five-minute cache timer after unmount.
function testClient() {
  return new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
}

beforeEach(() => {
  mockOnline.mockReturnValue(true);
  mockChange.mockReset();
  mockLabel.mockReset();
  mockVisitPhoto.mockReset();
  mockPhotoApi.readPhoto.mockReset();
  mockOutbox.retry.mockReset();
  mockEngine.trigger.mockReset();
  mockRetry.mockReset();
  mockEngine.refreshCounts.mockClear();
  mockDraftCount.mockReset().mockResolvedValue(0);
  mockSiteDrafts.mockReset().mockResolvedValue({});
  mockVisits.mockReset().mockResolvedValue([]);
  mockLeave.mockReset();
  mockCopy.mockReset();
  mockOpen.mockReset();
  mockSync.mockReturnValue({ pending: 0, needsAttention: 0, phase: 'idle' });
  mockReplace.mockReset();
  mockDismissTo.mockReset();
  mockToast.mockReset();
  mockRows.mockReturnValue({ rows: [], loaded: true, failed: true, retry: mockRetry });
});

it.each([[0, 0], [2, 1]])('identifies the offline profile with %i waiting and %i needing attention', async (pending, needsAttention) => {
  mockOnline.mockReturnValue(false);
  mockSync.mockReturnValue({ pending, needsAttention, phase: 'offline' });
  const client = testClient();
  await render(<QueryClientProvider client={client}><Me /></QueryClientProvider>);
  const status = screen.getByRole('button', {
    name: new RegExp(`Sync status: Offline.*Waiting, ${pending}.*Needs attention, ${needsAttention}`),
  });
  expect(within(status).getByText('Offline')).toBeVisible();
  await fireEvent.press(status);
  expect(mockOpen).toHaveBeenCalledWith('/sync');
});

it('shows drafts alongside waiting and refused counts when large type pushes the list off screen', async () => {
  const dimensions = jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 568, scale: 1.375, fontScale: 1.5 });
  try {
    mockOnline.mockReturnValue(false);
    mockDraftCount.mockResolvedValue(2);
    mockSync.mockReturnValue({ pending: 1, needsAttention: 0, phase: 'offline' });
    const client = testClient();
    await render(<QueryClientProvider client={client}><Me /></QueryClientProvider>);
    await screen.findByRole('button', { name: '2 unfinished drafts' });
    const status = screen.getByRole('button', { name: /Sync status: Offline.*Waiting, 1.*Needs attention, 0.*Drafts, 2/ });
    expect(within(status).getByText('Drafts')).toBeVisible();
    await fireEvent.press(status);
    expect(mockOpen).toHaveBeenCalledWith('/sync');
  } finally {
    dimensions.mockRestore();
  }
});

it('does not claim a clear queue when the latest count failed', async () => {
  mockSync.mockReturnValue({ phase: 'idle', countsFailed: true, pending: 0, needsAttention: 0 });
  const client = testClient();
  await render(<QueryClientProvider client={client}><Me /></QueryClientProvider>);
  await waitFor(() => expect(screen.queryByText('Checking saved work')).toBeNull());
  expect(screen.queryByText('Everything synced')).toBeNull();
  const status = screen.getByRole('button', { name: /Sync status: Check saved work/ });
  expect(within(status).queryByText('None')).toBeNull();
  await fireEvent.press(status);
  expect(mockOpen).toHaveBeenCalledWith('/sync');
});

it('links both the active check and the workday to the saved changes when counts fail', async () => {
  mockSync.mockReturnValue({ phase: 'idle', countsFailed: true, pending: 0, needsAttention: 0 });
  const view = await render(<VisitConnection savedVisit={false} />);
  expect(screen.queryByText('Synced')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /Check saved work/ }));
  expect(mockOpen).toHaveBeenLastCalledWith('/sync');
  mockOpen.mockClear();
  mockOnline.mockReturnValue(false);
  mockSync.mockReturnValue({ phase: 'offline', countsFailed: true, pending: 3, needsAttention: 1 });
  await view.rerender(<SyncBanner />);
  expect(screen.queryByText(/3 changes|1 change/)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /Check saved work.*Offline/ }));
  expect(mockOpen).toHaveBeenLastCalledWith('/sync');
});

it('rechecks the queue from On this phone and offers retry if the count still fails', async () => {
  mockSync.mockReturnValue({ phase: 'idle', countsFailed: true, pending: 0, needsAttention: 0 });
  mockRows.mockReturnValue({ rows: [], loaded: true, failed: false, retry: mockRetry });
  const client = testClient();
  await render(<QueryClientProvider client={client}><SyncStatus /></QueryClientProvider>);
  expect(mockEngine.refreshCounts).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Couldn’t confirm sync')).toBeVisible();
  expect(screen.getByText(/without sending it again/)).toBeVisible();
  expect(screen.queryByText('All caught up')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(mockEngine.refreshCounts).toHaveBeenCalledTimes(2);
  expect(mockRetry).toHaveBeenCalled();
});

it('distinguishes a stored recording from unsent work when only speech is waiting', async () => {
  mockSync.mockReturnValue({ pending: 1, needsAttention: 0, phase: 'backoff', waitingForSpeech: true });
  mockRows.mockReturnValue({ loaded: true, failed: false, rows: [{
    id: 'voice', status: 'pending', attempts: 1, path: '/v1/sessions/s/events', method: 'POST',
    body_json: '{"kind":"audio","payload":{"key":"protected","duration_ms":9000}}',
  }] });
  const client = testClient();
  const view = await render(<QueryClientProvider client={client}><Me /></QueryClientProvider>);
  expect(await screen.findByText('Transcript pending')).toBeVisible();
  expect(screen.queryByText('Waiting to send')).toBeNull();
  await view.rerender(<VisitConnection savedVisit={false} />);
  await fireEvent.press(screen.getByRole('button', { name: /Transcript pending.*recording is saved/i }));
  expect(mockOpen).toHaveBeenCalledWith('/sync');
  await view.rerender(<QueryClientProvider client={client}><SyncStatus /></QueryClientProvider>);
  expect(await screen.findByText('Saved recordings')).toBeVisible();
  expect(screen.getByText('Voice note')).toBeVisible();
  expect(screen.getByText(/You can keep working/)).toBeVisible();
  expect(screen.queryByText('Waiting to send')).toBeNull();
});

it('announces the last confirmed sync and number of saved pages on the Profile action', async () => {
  mockSync.mockReturnValue({
    pending: 0, needsAttention: 0, phase: 'idle', lastSyncedAt: Date.parse('2026-02-01T08:57:00Z'),
  });
  const client = testClient();
  await render(<QueryClientProvider client={client}><Me /></QueryClientProvider>);
  await screen.findByText('2 pages');
  const label = /Everything synced.*Last sync, .*08:57 UTC.*Available offline, 2 pages/;
  const status = screen.getByRole('button', { name: label });
  await fireEvent.press(status);
  expect(mockOpen).toHaveBeenCalledWith('/sync');
});

it('announces both counts on the Profile action and opens the saved work offline', async () => {
  mockOnline.mockReturnValue(false);
  mockSync.mockReturnValue({ pending: 3, needsAttention: 1, phase: 'offline' });
  await render(<QueryClientProvider client={testClient()}><Me /></QueryClientProvider>);
  const status = await screen.findByRole('button', { name: /Sync status: .*Waiting, 3.*Needs attention, 1/ });
  await fireEvent.press(status);
  expect(mockOpen).toHaveBeenCalledWith('/sync');
  expect(screen.getByTestId('needs-attention')).toBeVisible();
});

it.each([Me, SyncStatus])('lists unfinished work separately from a clear queue in %p', async Page => {
  mockRows.mockReturnValue({ rows: [], loaded: true, failed: false });
  mockDraftCount.mockResolvedValue(2);
  const client = testClient();
  await render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
  const link = await screen.findByRole('button', { name: '2 unfinished drafts' });
  expect(screen.queryByText(/Everything synced|All caught up/)).toBeNull();
  await fireEvent.press(link);
  expect(mockOpen).toHaveBeenCalledWith('/profile/drafts');
});

it.each([Me, SyncStatus])('keeps a draft check reachable after local storage fails in %p', async Page => {
  mockRows.mockReturnValue({ rows: [], loaded: true, failed: false });
  mockDraftCount.mockRejectedValue(new Error('Busy'));
  const client = testClient();
  await render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
  await fireEvent.press(await screen.findByRole('button', { name: 'Check saved drafts' }));
  expect(screen.queryByText(/Everything synced|All caught up/)).toBeNull();
  expect(mockOpen).toHaveBeenCalledWith('/profile/drafts');
});

it('opens the job directly when a saved report needs an equipment check', async () => {
  mockDrafts.mockResolvedValue([
    { key: 'report', target: { kind: 'job-repair', id: 'office', checkUnit: true }, site: 'Bay Office', unitChanged: true },
  ]);
  await render(<QueryClientProvider client={testClient()}><Drafts /></QueryClientProvider>);
  await fireEvent.press(await screen.findByRole('button', { name: /Repair report.*Bay Office.*Check unit/ }));
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/job/[id]', params: { id: 'office' } });
});

it('opens each kind of draft without accepting a proposal or sending a change', async () => {
  const targets = [
    [{ kind: 'new' }, 'New job', '/job/new'],
    [{ kind: 'site', id: 'j' }, 'Equipment', { pathname: '/job/[id]', params: { id: 'j' } }],
    [{ kind: 'job-repair', id: 'a' }, 'Repair report', { pathname: '/job/[id]/close', params: { id: 'a' } }],
    [{ kind: 'reading', id: 'r', cardSeq: 8 }, 'Reading', { pathname: '/session/[id]', params: { id: 'r', reading: '8' } }],
    [{ kind: 'session-repair', id: 's', manual: true }, 'Repair report', { pathname: '/session/[id]/close', params: { id: 's', manual: '1' } }],
    [{ kind: 'session-repair', id: 'g', manual: false }, 'Repair report', { pathname: '/session/[id]/close', params: { id: 'g' } }],
  ] as const satisfies readonly [NonNullable<DraftSummary['target']>, string, unknown][];
  mockDrafts.mockResolvedValue([
    ...targets.map(([target], i) => ({ key: String(i), target, site: `Site ${i}`, step: target.kind === 'reading' ? 3 : null })),
    { key: 'damaged', target: null },
  ]);
  const client = testClient();
  await render(<QueryClientProvider client={client}><Drafts /></QueryClientProvider>);
  expect(await screen.findByText('Draft unavailable')).toBeVisible();
  expect(screen.queryByRole('button', { name: /Draft unavailable/ })).toBeNull();
  expect(screen.getByText(/Step 3/)).toBeVisible();
  for (const [i, [, title, href]] of targets.entries()) {
    await fireEvent.press(screen.getByRole('button', { name: new RegExp(`${title}.*Site ${i}`) }));
    expect(mockOpen).toHaveBeenLastCalledWith(href);
  }
  expect(mockLeave).not.toHaveBeenCalled();
});

it('distinguishes same-site repair drafts and opens the indicated work without exposing form fields', async () => {
  const client = testClient();
  const item = (key: string, serial: string) => ({ key, site: 'Clinic', serial, target: { kind: 'job-repair', id: key } });
  mockDrafts.mockResolvedValue([
    item('north', 'WT-201'), item('south', 'WT-203'),
    { ...item('changed', ''), site: null, unitChanged: true, reference: 'WO-774' },
    { ...item('unique', 'AR-101'), site: 'Parkside' },
    { ...item('morning', ''), site: 'Depot', openedAt: '2026-12-12T06:00:00Z' },
    { ...item('later', ''), site: 'Depot', openedAt: '2026-12-12T09:12:00Z' },
    { ...item('call', 'PL-33'), site: 'Factory', openedAt: '2026-12-12T10:30:00Z' },
    { ...item('again', 'PL-33'), site: 'Factory', openedAt: '2026-12-12T10:30:31Z' },
    { ...item('return', 'PL-33'), site: 'Factory', openedAt: '2026-12-12T11:42:00Z' },
  ]);
  await render(<QueryClientProvider client={client}><Drafts /></QueryClientProvider>);
  const south = await screen.findByRole('button', { name: /Repair report.*Clinic.*WT-203/ });
  expect(within(south).getByText(/S\/N WT-203/)).toBeVisible();
  expect(screen.getByRole('button', { name: /Repair report.*Clinic.*WT-201/ })).toBeVisible();
  expect(screen.getByRole('button', { name: /Repair report.*WO-774.*Unit changed/ })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Repair report, Parkside' })).toBeVisible();
  expect(screen.getByRole('button', { name: /Repair report.*Depot.*Opened.*06:00/ })).toBeVisible();
  expect(screen.getByRole('button', { name: /Repair report.*Depot.*Opened.*09:12/ })).toBeVisible();
  expect(screen.getByRole('button', { name: /Factory.*PL-33.*10:30:00/ })).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: /Factory.*PL-33.*10:30:31/ }));
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/job/[id]/close', params: { id: 'again' } });
  expect(screen.getByRole('button', { name: /Factory.*PL-33.*11:42/ })).toBeVisible();
  await fireEvent.press(south);
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/job/[id]/close', params: { id: 'south' } });
});

it('distinguishes unavailable draft storage from an empty phone and retries', async () => {
  mockDrafts.mockRejectedValueOnce(new Error('Busy')).mockResolvedValue([]);
  const client = testClient();
  await render(<QueryClientProvider client={client}><Drafts /></QueryClientProvider>);
  await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No unfinished drafts')).toBeVisible();
});

it('shows a saved job time once with offline status and keeps refused work actionable', async () => {
  const savedCopy = 'Showing the copy saved 8 minutes ago.';
  mockSync.mockReturnValue({ pending: 0, needsAttention: 0, phase: 'offline' });
  const view = await render(<SyncBanner savedCopy={savedCopy} />);
  expect(within(screen.getByTestId('sync-banner')).getByText(savedCopy)).toBeVisible();
  expect(screen.getAllByText(savedCopy)).toHaveLength(1);
  expect(screen.queryByText('Your work saves on this phone')).toBeNull();
  mockSync.mockReturnValue({ pending: 3, needsAttention: 0, phase: 'offline' });
  await view.rerender(<SyncBanner savedCopy={savedCopy} />);
  expect(screen.getByText('Offline · 3 waiting')).toBeVisible();
  expect(within(screen.getByTestId('sync-banner')).getByText(savedCopy)).toBeVisible();
  await view.rerender(<SyncBanner refusedReport="report" savedCopy={savedCopy} />);
  await fireEvent.press(screen.getByRole('button', { name: /Review unsent report/ }));
  expect(mockOpen).toHaveBeenLastCalledWith({ pathname: '/sync/attention', params: { change: 'report' } });
  expect(screen.getAllByText(savedCopy)).toHaveLength(1);
  mockSync.mockReturnValue({ pending: 0, needsAttention: 0, phase: 'idle' });
  await view.rerender(<SyncBanner savedCopy={savedCopy} />);
  expect(screen.getByText(savedCopy)).toBeVisible();
  await view.rerender(<SyncBanner />);
  expect(screen.queryByText(savedCopy)).toBeNull();
});

it('keeps routine changes in the Day header and gives refused work its own action', async () => {
  function Day() {
    const { status, alert } = useDaySync(true);
    return <><View testID="header">{status}</View>{alert}</>;
  }
  mockSync.mockReturnValue({ pending: 3, needsAttention: 0, phase: 'offline' });
  const view = await render(<Day />);
  const header = () => within(screen.getByTestId('header'));
  expect(header().getByText('Offline')).toBeVisible();
  expect(header().getByText('3 waiting')).toBeVisible();
  mockSync.mockReturnValue({ pending: 3, needsAttention: 0, phase: 'sending' });
  await view.rerender(<Day />);
  expect(header().getByText('Sending 3')).toBeVisible();
  mockSync.mockReturnValue({ pending: 0, needsAttention: 1, phase: 'idle' });
  await view.rerender(<Day />);
  expect(header().queryByText('Sending 3')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /1 change needs attention/ }));
  expect(mockOpen).toHaveBeenLastCalledWith('/sync/attention');
});

it('keeps the saved visit distinct from confirmed, waiting and refused work', async () => {
  const view = await render(<VisitConnection savedVisit />);
  const chip = () => screen.getByTestId('visit-connection');
  expect(chip()).toHaveTextContent('Saved visit');
  expect(screen.queryByText('Synced')).toBeNull();
  mockSync.mockReturnValue({ pending: 3, needsAttention: 0, phase: 'offline' });
  await view.rerender(<VisitConnection savedVisit={false} />);
  expect(screen.getByText('Offline')).toBeVisible();
  expect(screen.getByText('3 waiting')).toBeVisible();
  await fireEvent.press(chip());
  expect(mockOpen).toHaveBeenLastCalledWith('/sync');
  mockSync.mockReturnValue({ pending: 0, needsAttention: 1, phase: 'idle' });
  await view.rerender(<VisitConnection savedVisit={false} />);
  await fireEvent.press(screen.getByRole('button', { name: /1 change needs attention/ }));
  expect(mockOpen).toHaveBeenLastCalledWith('/sync/attention');
  mockSync.mockReturnValue({ pending: 0, needsAttention: 0, phase: 'idle' });
  await view.rerender(<VisitConnection savedVisit={false} />);
  expect(chip()).toHaveTextContent('Synced');
});

it('says Online while a reading is still a draft and keeps connection problems visible', async () => {
  const view = await render(<VisitConnection savedVisit={false} draft />);
  const link = screen.getByRole('button', { name: 'Online' });
  expect(link).toBeVisible();
  expect(screen.queryByText('Synced')).toBeNull();
  await fireEvent.press(link);
  expect(mockOpen).toHaveBeenCalledWith('/sync');
  await view.rerender(<VisitConnection savedVisit draft />);
  expect(screen.getByText('Saved visit')).toBeVisible();
  mockSync.mockReturnValue({ pending: 2, needsAttention: 0, phase: 'offline' });
  await view.rerender(<VisitConnection savedVisit={false} draft />);
  expect(screen.getByText('Offline')).toBeVisible();
  expect(screen.getByText('2 waiting')).toBeVisible();
});

it.each([true, false])('distinguishes a recording awaiting confirmation from one still to send (online %s)', async online => {
  mockOnline.mockReturnValue(online);
  mockSync.mockReturnValue({ phase: online ? 'backoff' : 'offline', pending: 1, needsAttention: 0, nextAttemptAt: Date.now() + 5000 });
  const voice = { id: 'voice', status: 'pending', path: '/v1/sessions/s/events', method: 'POST', body_json: '{"kind":"audio","payload":{"key":"private"}}' };
  mockRows.mockReturnValue({ loaded: true, failed: false, rows: [{ ...voice, attempts: 0 }] });
  const client = testClient();
  const status = () => <QueryClientProvider client={client}><SyncStatus /></QueryClientProvider>;
  const view = await render(status());
  expect(screen.getByText('Waiting to send')).toBeVisible();
  mockRows.mockReturnValue({ loaded: true, failed: false, rows: [{ ...voice, attempts: 1, last_status_code: 503 }] });
  await view.rerender(status());
  expect(screen.getByText('Awaiting confirmation')).toBeVisible();
  expect(screen.getByText('Voice note')).toBeVisible();
  expect(screen.queryByText(/private/)).toBeNull();
});

it('separates sent recordings from new captures and identifies them by time without showing keys', async () => {
  mockOnline.mockReturnValue(false);
  mockSync.mockReturnValue({ phase: 'offline', pending: 3, needsAttention: 0 });
  const voice = { status: 'pending', path: '/v1/sessions/s/events', method: 'POST',
    body_json: '{"kind":"audio","payload":{"key":"private"}}' };
  mockRows.mockReturnValue({ loaded: true, failed: false, rows: [
    { ...voice, id: 'first', attempts: 3, created_at: '2026-12-13T06:01:03Z' },
    { ...voice, id: 'next', status: 'syncing', attempts: 0, created_at: '2026-12-13T06:01:30Z' },
    { ...voice, id: 'last', attempts: 0, created_at: '2026-12-13T06:01:41Z' },
  ] });
  const client = testClient();
  await render(<QueryClientProvider client={client}><SyncStatus /></QueryClientProvider>);
  expect(screen.getByText('Awaiting confirmation').parent).toHaveTextContent(/06:01:03.*06:01:30/);
  expect(screen.getByText('Waiting to send').parent).toHaveTextContent(/13 Dec 2026, 06:01:41/);
  expect(screen.getByText('Waiting to send').parent).not.toHaveTextContent(/06:01:03/);
  expect(screen.getAllByText('Voice note')).toHaveLength(3);
  expect(screen.queryByText(/private/)).toBeNull();
});

it('offers a queue review instead of an early retry while the server is busy', async () => {
  const retryAt = Date.now() + 20_000;
  const snapshot = { phase: 'backoff', pending: 1, needsAttention: 0, nextAttemptAt: retryAt };
  mockSync.mockReturnValue({ ...snapshot, retryAllowedAt: retryAt });
  const view = await render(<VisitConnection savedVisit={false} />);
  expect(screen.getByTestId('visit-connection')).toHaveTextContent('1 waiting');
  await fireEvent.press(screen.getByTestId('visit-connection'));
  expect(mockOpen).toHaveBeenLastCalledWith('/sync');
  mockRows.mockReturnValue({ loaded: true, failed: false, rows: [
    { id: 'work', status: 'pending', path: '/v1/jobs', method: 'POST', body_json: '{}' },
  ] });
  const client = testClient();
  const status = () => <QueryClientProvider client={client}><SyncStatus /></QueryClientProvider>;
  await view.rerender(status());
  expect(screen.getByTestId('sync-now')).toBeDisabled();
  expect(screen.getByText(/Trying again in/)).toBeVisible();
  // A local network error with no server delay can still be retried immediately.
  mockSync.mockReturnValue({ ...snapshot, retryAllowedAt: null });
  await view.rerender(status());
  expect(screen.getByTestId('sync-now')).toBeEnabled();
});

it('links a refused cancellation to its own review even when other work is waiting', async () => {
  mockSync.mockReturnValue({ pending: 2, needsAttention: 2, phase: 'idle' });
  const banner = (changed: boolean) => <SyncBanner refusedCancellation={{ id: 'cancellation', changed }} />;
  const view = await render(banner(true));
  const review = screen.getByRole('button', { name: /Review cancellation.*job changed/i });
  await fireEvent.press(review);
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/sync/attention', params: { change: 'cancellation' } });
  await view.rerender(banner(false));
  expect(screen.queryByText(/job changed/i)).toBeNull();
  expect(screen.getByRole('button', { name: /Review cancellation.*not accepted/i })).toBeEnabled();
});

it.each([SyncStatus, Attention])('offers recovery if the queue cannot be read on %p', async (Page) => {
  await render(<QueryClientProvider client={testClient()}><Page /></QueryClientProvider>);
  expect(screen.queryByText('All caught up')).toBeNull();
  expect(screen.queryByText('Nothing to review')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(mockRetry).toHaveBeenCalledTimes(1);
});

it.each([
  [[], 'Nothing is waiting to send.'],
  [[{ status: 'pending' }], '1 change hasn’t synced yet.'],
  [[{ status: 'pending' }, { status: 'syncing' }], '2 changes haven’t synced yet.'],
] as const)('distinguishes an empty review list from a finished sync with %j', async (rows, message) => {
  mockRows.mockReturnValue({ rows, loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  expect(screen.getByRole('header', { name: 'Nothing to review' })).toBeVisible();
  expect(screen.getByText(message)).toBeVisible();
  expect(screen.getByRole('button', { name: 'View sync status' })).toBeEnabled();
});

it.each([0, 2])('distinguishes an empty queue with %i drafts when offline', async count => {
  mockOnline.mockReturnValue(false);
  mockRows.mockReturnValue({ rows: [], loaded: true, failed: false });
  mockDraftCount.mockResolvedValue(count);
  const client = testClient();
  await render(<QueryClientProvider client={client}><SyncStatus /></QueryClientProvider>);
  expect(await screen.findByRole('header', { name: count ? 'Saved drafts' : 'Offline' })).toBeVisible();
  expect(screen.getByText(count ? /Open a draft to finish it/ : /Nothing is waiting to send/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Check connection' })).toBeEnabled();
  expect(screen.queryByText(/server confirms|All caught up/)).toBeNull();
});

it('keeps the safe exit available and pauses deletion while a receipt updates the draft count', async () => {
  mockRows.mockReturnValue({ rows: [], loaded: true, failed: false });
  let finish!: (n: number) => void;
  mockDraftCount.mockResolvedValueOnce(1).mockImplementationOnce(() => new Promise<number>(resolve => { finish = resolve; }));
  const client = testClient();
  await render(<QueryClientProvider client={client}><SignOut /></QueryClientProvider>);
  expect(await screen.findByRole('header', { name: 'Delete 1 draft?' })).toBeVisible();
  await act(async () => { void client.invalidateQueries({ queryKey: ['drafts'] }); });
  await waitFor(() => expect(screen.getByTestId('confirm-sign-out')).toBeDisabled());
  expect(screen.getByRole('button', { name: 'Stay signed in' })).toBeEnabled();
  await fireEvent.press(screen.getByTestId('confirm-sign-out'));
  expect(mockLeave).not.toHaveBeenCalled();
  await act(async () => { finish(0); });
  expect(await screen.findByText(/Your changes are synced/)).toBeVisible();
  expect(screen.getByTestId('confirm-sign-out')).toBeEnabled();
});

it('warns on sign-out when the queue cannot be checked', async () => {
  await render(<QueryClientProvider client={testClient()}><SignOut /></QueryClientProvider>);
  expect(await screen.findByRole('button', { name: 'Delete and sign out' })).toBeTruthy();
  expect(screen.queryByText(/Your changes are synced/)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(mockRetry).toHaveBeenCalledTimes(1);
  expect(mockLeave).not.toHaveBeenCalled();
});

it('counts unsent work and leaves the deletion prompt when reviewing the queue', async () => {
  mockRows.mockReturnValue({ rows: [{ status: 'pending' }, { status: 'needs_attention' }], loaded: true, failed: false });
  mockDraftCount.mockResolvedValueOnce(1);
  await render(<QueryClientProvider client={testClient()}><SignOut /></QueryClientProvider>);
  expect(await screen.findByRole('header', { name: 'Delete 1 draft and 2 unsent changes?' })).toBeVisible();
  await fireEvent.press(screen.getByText('Review unsent work'));
  expect(mockReplace).toHaveBeenCalledWith('/sync');
  expect(mockLeave).not.toHaveBeenCalled();
});

it('rechecks drafts after a failed read and lets the technician return to them without signing out', async () => {
  mockRows.mockReturnValue({ rows: [], loaded: true, failed: false });
  mockDraftCount.mockRejectedValueOnce(new Error('Local storage busy')).mockResolvedValueOnce(2);
  await render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SignOut /></QueryClientProvider>);
  await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('header', { name: 'Delete 2 drafts?' })).toBeVisible();
  await fireEvent.press(screen.getByText('2 unsent drafts'));
  expect(mockReplace).toHaveBeenCalledWith('/profile/drafts');
  expect(mockLeave).not.toHaveBeenCalled();
});

it('warns when a local change exists before the sync counters catch up', async () => {
  mockRows.mockReturnValue({ rows: [{ id: 'queued', status: 'pending' }], loaded: true, failed: false, retry: mockRetry });
  await render(<QueryClientProvider client={testClient()}><SignOut /></QueryClientProvider>);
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

const refusedCancel = {
  id: 'cancel', status: 'needs_attention', last_status_code: 412, created_at: '2026-12-02T12:30:00Z',
  path: '/v1/jobs/office/cancel', resource_id: 'office', method: 'POST', body_json: '{}',
  server_current: JSON.stringify({ id: 'office', reported_fault: 'Front desk called' }),
};

it('distinguishes matching waiting changes by save order even within the same second', async () => {
  mockOnline.mockReturnValue(false);
  mockSync.mockReturnValue({ phase: 'offline', pending: 2, needsAttention: 0 });
  const note = {
    status: 'pending', path: '/v1/sessions/visit/events', method: 'POST', attempts: 0,
    body_json: JSON.stringify({ kind: 'note', payload: { text: 'Filter changed' } }),
    created_at: '2026-12-02T12:30:09.123Z',
  };
  mockRows.mockReturnValue({ loaded: true, failed: false, rows: [
    { ...note, id: 'z', seq: 4 }, { ...note, id: 'a', seq: 5 },
  ] });
  const client = testClient();
  await render(<QueryClientProvider client={client}><SyncStatus /></QueryClientProvider>);
  const waiting = screen.getByText('Waiting to send').parent;
  expect(waiting).toHaveTextContent(/Filter changed.*12:30:09 · 1 of 2.*Filter changed.*12:30:09 · 2 of 2/);
});

it('identifies the exact rejected change in the queue, the review and the discard confirmation', async () => {
  const rows = [
    { ...refusedCancel, seq: 2, id: 'second', created_at: '2026-12-02T12:30:20Z' },
    { ...refusedCancel, seq: 1, id: 'first', created_at: '2026-12-02T12:30:05Z' },
  ];
  mockRows.mockReturnValue({ rows, loaded: true, failed: false });
  mockSync.mockReturnValue({ phase: 'idle', pending: 0, needsAttention: 2 });
  const client = testClient();
  const view = await render(<QueryClientProvider client={client}><SyncStatus /></QueryClientProvider>);
  await fireEvent.press(screen.getByRole('button', { name: /Cancel a job.*Front desk called.*12:30:20/ }));
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/sync/attention', params: { change: 'second' } });
  await view.rerender(<QueryClientProvider client={client}><Attention /></QueryClientProvider>);
  const selected = within(screen.getByTestId('attention-second'));
  expect(selected.getByText(/12:30:20/)).toBeVisible();
  expect(selected.queryByText(/12:30:05/)).toBeNull();
  await fireEvent.press(selected.getByTestId('attention-discard'));
  const preview = within(screen.getByTestId('discard-preview'));
  expect(preview.getByText(/12:30:20/)).toBeVisible();
  expect(preview.queryByText(/12:30:05/)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Keep it' }));
  expect(screen.queryByTestId('confirm-discard')).toBeNull();
  expect(screen.getByTestId('attention-first')).toBeVisible();
  expect(screen.getByTestId('attention-second')).toBeVisible();
});

it('keeps the matching local site visible from a rejected job through discard without exposing the address', async () => {
  const job = {
    id: 'first', resource_id: 'office', created_at: '2026-12-02T12:30:00Z', status: 'needs_attention',
    method: 'POST', path: '/v1/jobs', last_status_code: 409,
    body_json: JSON.stringify({ id: 'office', reported_fault: 'Fan noisy' }),
  };
  const mismatched = { ...job, id: 'second', resource_id: 'warehouse' };
  mockSiteDrafts.mockResolvedValue({
    office: { kind: 'new', name: 'West Laundry', address: 'Staff entrance' },
    warehouse: { kind: 'new', name: 'Unrelated site', address: 'Private' },
  });
  mockRows.mockReturnValue({ rows: [job, mismatched], loaded: true, failed: false });
  mockSync.mockReturnValue({ phase: 'idle', pending: 0, needsAttention: 2 });
  const client = testClient();
  const view = await render(<QueryClientProvider client={client}><SyncStatus /></QueryClientProvider>);
  const action = await screen.findByRole('button', { name: /New job.*West Laundry.*Fan noisy/ });
  expect(screen.queryByText(/Unrelated site|Private|Staff entrance/)).toBeNull();
  await fireEvent.press(action);
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/sync/attention', params: { change: 'first' } });
  await view.rerender(<QueryClientProvider client={client}><Attention /></QueryClientProvider>);
  const card = within(screen.getByTestId('attention-first'));
  expect(card.getByText('West Laundry')).toBeVisible();
  expect(within(screen.getByTestId('attention-second')).queryByText(/West Laundry|Unrelated site/)).toBeNull();
  await fireEvent.press(card.getByTestId('attention-discard'));
  const preview = within(screen.getByTestId('discard-preview'));
  expect(preview.getByText('West Laundry')).toBeVisible();
  expect(preview.queryByText(/Staff entrance|Private/)).toBeNull();
  expect(screen.getByText(/site choice/i)).toBeVisible();
});

const unitConflict = {
  ...refusedCancel, id: 'setup', path: '/v1/assets', last_status_code: 409, seq: 6,
  body_json: JSON.stringify({ id: 'provisional', manufacturer_text: 'Aurora', serial: 'Ac12', model_text: 'A24', site_id: 'officeSite' }),
  server_current: JSON.stringify({ id: 'existing', site_id: 'laundry', version: 2, has_manuals: false,
    manufacturer_text: 'AURORA', model_text: 'A20', serial: 'Ac12', site_name: 'West Laundry' }),
};
const heldLink = {
  ...refusedCancel, id: 'link', seq: 7, method: 'PATCH', path: '/v1/jobs/office', if_match: '"3"',
  body_json: JSON.stringify({ asset_id: 'provisional' }), last_status_code: 424, server_current: null,
};

const expiredLabel = {
  ...unitConflict, last_error: 'upload_not_found: The upload is no longer available. Try again to send the file from this phone.',
  last_status_code: 404, server_current: null,
  body_json: JSON.stringify({ ...JSON.parse(unitConflict.body_json), nameplate_photo_key: 'local://private' }),
};

const visitShot = {
  ...expiredLabel, id: 'shot', resource_id: 'visit', path: '/v1/sessions/visit/events',
  body_json: JSON.stringify({ id: 'shot', kind: 'photo', payload: { key: 'local://private' } }),
};

const assignedJob = {
  id: 'job', assigned_to: 'tech', status: 'in_progress', asset_id: 'unit',
  session: { id: 'visit', job_id: 'job', status: 'active' },
  asset: { id: 'unit', site_name: 'West Laundry', site_address: 'Private driveway', serial: 'AC-7' },
};

it('identifies the visit on waiting and refused evidence through review and discard while offline', async () => {
  mockOnline.mockReturnValue(false);
  mockVisits.mockResolvedValue([assignedJob]);
  const clip = {
    ...visitShot, id: 'clip', status: 'pending', last_status_code: null, last_error: null,
    body_json: JSON.stringify({ id: 'clip', kind: 'audio', payload: { key: 'local://clip' } }),
  };
  mockRows.mockReturnValue({ rows: [visitShot, clip], loaded: true, failed: false });
  mockSync.mockReturnValue({ phase: 'offline', pending: 1, needsAttention: 1 });
  const client = testClient();
  const view = await render(<QueryClientProvider client={client}><SyncStatus /></QueryClientProvider>);
  const title = 'West Laundry · S/N AC-7';
  const review = await screen.findByRole('button', { name: 'Photo, ' + title });
  expect(screen.getAllByText(title)).toHaveLength(2);
  expect(screen.queryByText(/Private driveway|local:\/\//)).toBeNull();
  await fireEvent.press(review);
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/sync/attention', params: { change: 'shot' } });
  await view.rerender(<QueryClientProvider client={client}><Attention /></QueryClientProvider>);
  const card = within(screen.getByTestId('attention-shot'));
  expect(await card.findByText(title)).toBeVisible();
  await fireEvent.press(card.getByTestId('attention-discard'));
  expect(within(screen.getByTestId('discard-preview')).getByText(title)).toBeVisible();
  await act(async () => { client.setQueryData(['saved-visits', 'tech', 'me'], []); });
  await waitFor(() => expect(screen.queryAllByText(title)).toHaveLength(0));
  expect(screen.getByTestId('confirm-discard')).toBeEnabled();
});

it('shows a voice note length from the queue through discard without exposing the upload', async () => {
  const clip = { ...visitShot, id: 'clip', body_json: JSON.stringify({
    id: 'clip', kind: 'audio', payload: { key: 'local://recording', duration_ms: 4855 },
  }) };
  mockRows.mockReturnValue({ rows: [clip], loaded: true, failed: false });
  mockVisits.mockResolvedValue([assignedJob]);
  const client = testClient();
  const view = await render(<QueryClientProvider client={client}><SyncStatus /></QueryClientProvider>);
  const row = await screen.findByRole('button', { name: 'Voice note, West Laundry · S/N AC-7, 5 seconds' });
  await fireEvent.press(row);
  await view.rerender(<QueryClientProvider client={client}><Attention /></QueryClientProvider>);
  const card = within(screen.getByTestId('attention-clip'));
  expect(await card.findByText('5 seconds')).toBeVisible();
  await fireEvent.press(card.getByText('Show details'));
  expect(card.getByText('Length')).toBeVisible();
  expect(card.queryByText(/duration ms|4855|local:|^audio$/i)).toBeNull();
  await fireEvent.press(card.getByTestId('attention-discard'));
  expect(within(screen.getByTestId('discard-preview')).getByText('5 seconds')).toBeVisible();
});

it('leaves the visit unnamed for mismatches, access refusals and other assignments', async () => {
  const denied = { ...visitShot, id: 'denied', last_status_code: 403, last_error: 'forbidden: No access',
    body_json: JSON.stringify({ id: 'denied', kind: 'photo' }) };
  const mismatched = { ...visitShot, id: 'mismatch' };
  mockVisits.mockResolvedValue([assignedJob]);
  mockRows.mockReturnValue({ rows: [visitShot, denied, mismatched], loaded: true, failed: false });
  const client = testClient();
  await render(<QueryClientProvider client={client}><Attention /></QueryClientProvider>);
  expect(await screen.findAllByText(/West Laundry/)).toHaveLength(1);
  expect(within(screen.getByTestId('attention-shot')).getByText(/West Laundry/)).toBeVisible();
  const duplicate = { ...assignedJob, id: 'other', session: { ...assignedJob.session, job_id: 'other' } };
  for (const jobs of [
    [assignedJob, duplicate],
    [{ ...assignedJob, assigned_to: 'someone-else' }], [{ ...assignedJob, assigned_to: null }],
    [{ ...assignedJob, asset_id: 'replacement' }], [{ ...assignedJob, status: 'closed' }],
    [{ ...assignedJob, session: { ...assignedJob.session, id: 'another' } }],
    [{ ...assignedJob, session: { ...assignedJob.session, job_id: 'different' } }],
    [{ ...assignedJob, session: { ...assignedJob.session, status: 'abandoned' } }],
  ]) {
    await act(async () => { client.setQueryData(['saved-visits', 'tech', 'me'], jobs); });
    await waitFor(() => expect(screen.queryByText(/West Laundry|AC-7/)).toBeNull());
    await act(async () => { client.setQueryData(['saved-visits', 'tech', 'me'], [assignedJob]); });
    expect(await screen.findByText(/West Laundry/)).toBeVisible();
  }
});

it('distinguishes photos from two visits without a site or serial on one of them', async () => {
  mockVisits.mockResolvedValue([assignedJob, {
    ...assignedJob, id: 'two', asset: { id: 'u2' }, asset_id: 'u2', external_ref: 'R-29',
    session: { id: 'next', job_id: 'two', status: 'concluded' },
  }]);
  const second = { ...visitShot, id: 'second', resource_id: 'next', path: '/v1/sessions/next/events',
    body_json: JSON.stringify({ id: 'second', kind: 'photo', payload: { key: 'local://other' } }) };
  mockRows.mockReturnValue({ rows: [visitShot, second], loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  const first = within(screen.getByTestId('attention-shot'));
  const other = within(screen.getByTestId('attention-second'));
  expect(await first.findByText('West Laundry · S/N AC-7')).toBeVisible();
  expect(other.getByText('Work order R-29')).toBeVisible();
  expect(first.queryByText(/R-29/)).toBeNull();
  expect(other.queryByText(/West Laundry|AC-7/)).toBeNull();
});

it.each([['visit', undefined], ['step', 7]] as const)('opens the %s photo from its refusal without sending it', async (kind, step) => {
  const shot = {
    ...visitShot, body_json: JSON.stringify({ id: 'shot', kind: 'photo', payload: { key: 'local://private', for_card_seq: step } }),
  };
  mockOnline.mockReturnValue(false);
  mockVisitPhoto.mockResolvedValue('file:///pending/held.jpg');
  mockRows.mockReturnValue({ rows: [shot], loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  const open = screen.getByRole('button', { name: `View ${kind} photo` });
  expect(open).toBeEnabled();
  expect(screen.getByTestId('attention-retry')).toBeDisabled();
  await fireEvent.press(open);
  const preview = await screen.findByTestId('review-preview');
  expect(preview).toHaveProp('source', { uri: 'file:///pending/held.jpg' });
  expect(mockVisitPhoto).toHaveBeenCalledWith('visit', 'shot', 'refused');
  await fireEvent.press(screen.getByRole('button', { name: 'Close photo' }));
  expect(screen.queryByTestId('review-preview')).toBeNull();
  mockVisitPhoto.mockResolvedValue(null);
  mockOnline.mockReturnValue(true);
  await fireEvent.press(open);
  expect(await screen.findByText('Could not open this photo.')).toBeVisible();
  expect(mockPhotoApi.readPhoto).not.toHaveBeenCalled();
  expect(screen.queryByText(/local:\/\//)).toBeNull();
  expect(mockOutbox.retry).not.toHaveBeenCalled();
});

it('keeps refused photo access out of missing visits, recordings and mismatched events', async () => {
  const rows = [
    { ...visitShot, last_error: 'not_found: Missing visit' },
    { ...visitShot, id: 'another' },
    { ...visitShot, id: 'audio', body_json: JSON.stringify({ id: 'audio', kind: 'audio', payload: { key: 'local://file' } }) },
  ];
  mockRows.mockReturnValue({ rows, loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  expect(screen.queryByRole('button', { name: /View .* photo/ })).toBeNull();
});

it.each([404, 410])('confirms saving without a lost photo after a %i and keeps the typed details on cancel', async status => {
  mockLabel.mockResolvedValue(null);
  const unit = status === 410 ? { ...expiredLabel, last_status_code: status, last_error: 'file_missing: Missing file' } : expiredLabel;
  mockRows.mockReturnValue({ rows: [heldLink, unit], loaded: true, failed: false });
  mockOutbox.retry.mockResolvedValue(true);
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  const card = within(screen.getByTestId('attention-setup'));
  const save = await card.findByRole('button', { name: 'Save without photo' });
  expect(card.queryByTestId('attention-retry')).toBeNull();
  expect(card.queryByText(/try again to send/i)).toBeNull();
  await fireEvent.press(save);
  const confirmation = screen.getByTestId('confirm-without-photo');
  expect(confirmation).toBeVisible();
  expect(screen.getByText(/link the unit to the job/i)).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  expect(mockOutbox.retry).not.toHaveBeenCalled();
  expect(card.getByText(/Ac12/)).toBeVisible();
  await fireEvent.press(save);
  await fireEvent.press(screen.getByTestId('confirm-without-photo'));
  await waitFor(() => expect(mockOutbox.retry).toHaveBeenCalledWith('setup', {
    withoutPhoto: { creation: 'setup', link: 'link' },
  }));
  expect(mockEngine.trigger).toHaveBeenCalledWith('manual');
});

it('opens the missing photo first when the save directs the technician to the blocked link', async () => {
  mockChange.mockReturnValue(heldLink.id);
  mockLabel.mockResolvedValue('file:///pending/scan');
  mockRows.mockReturnValue({ rows: [heldLink, expiredLabel], loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  const [first] = screen.getAllByTestId(/^attention-(setup|link)$/);
  expect(first).toHaveProp('testID', 'attention-setup');
  expect(await within(first!).findByLabelText('Check the saved photo')).toBeVisible();
  expect(within(first!).getByText('Your change')).toBeVisible();
});

it('shows the retained photo on the right unit and treats its held link as part of the same change', async () => {
  mockLabel.mockResolvedValue('file:///pending/scan');
  mockRows.mockReturnValue({ rows: [heldLink, expiredLabel], loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  const card = within(screen.getByTestId('attention-setup'));
  expect(await card.findByLabelText('Check the saved photo')).toBeVisible();
  expect(mockLabel).toHaveBeenCalledWith('office', 'setup');
  expect(card.getByText(/Ac12/)).toBeVisible();
  expect(card.getByTestId('attention-retry')).toBeEnabled();
  expect(card.queryByText(/already on file/)).toBeNull();
  const link = within(screen.getByTestId('attention-link'));
  expect(link.queryByTestId('attention-retry')).toBeNull();
  expect(link.getByText(/nameplate photo/i)).toBeVisible();
  await fireEvent.press(link.getByRole('button', { name: 'Discard unit and link' }));
  expect(screen.getByTestId('confirm-discard')).toHaveTextContent('Discard unit and link');
  expect(within(screen.getByTestId('discard-preview')).getByText(/Ac12/)).toBeVisible();
  expect(screen.queryByText(/local:|private|pending\//)).toBeNull();
});

it('opens the saved job from either half of a duplicate unit even when the held link is shown first', async () => {
  mockRows.mockReturnValue({ rows: [heldLink, unitConflict], loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  for (const id of ['setup', 'link']) {
    const card = within(screen.getByTestId('attention-' + id));
    expect(card.getByText(/Ac12/)).toBeVisible();
    expect(card.queryByTestId('attention-retry')).toBeNull();
    await fireEvent.press(card.getByRole('button', { name: 'View job' }));
    expect(mockDismissTo).toHaveBeenLastCalledWith({ pathname: '/job/[id]', params: { id: 'office' } });
  }
  expect(mockDismissTo).toHaveBeenCalledTimes(2);
});

it.each([
  { path: '/v1/jobs/elsewhere' }, { resource_id: 'other' }, { last_status_code: 403 },
  { body_json: '{"asset_id":"different"}' }, { seq: 1 }, { method: 'POST' },
])('does not infer the affected job from an unrelated refusal %j', async change => {
  mockRows.mockReturnValue({ rows: [unitConflict, { ...heldLink, ...change }], loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  expect(screen.queryByRole('button', { name: 'View job' })).toBeNull();
});

it('confirms that discarding a refused unit removes its held link together', async () => {
  mockRows.mockReturnValue({ rows: [unitConflict, heldLink], loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  const link = within(screen.getByTestId('attention-link'));
  await fireEvent.press(link.getByRole('button', { name: 'Discard unit and link' }));
  expect(screen.getByTestId('confirm-discard')).toHaveTextContent('Discard unit and link');
  expect(screen.getByText(/job and unit on file stay unchanged/)).toBeVisible();
  expect(within(screen.getByTestId('discard-preview')).getByText(/Ac12/)).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Keep it' }));
  expect(screen.queryByTestId('confirm-discard')).toBeNull();
});

it('opens an unsent report for review before removing the equipment it depends on', async () => {
  const report = { ...heldLink, id: 'fix', seq: 8, method: 'POST', path: '/v1/jobs/office/close', body_json: JSON.stringify({
    expected_asset_id: 'provisional', expected_fix_count: 0,
    fix_record: { id: 'repair', accepted_brain_conclusion: false, root_cause: 'Loose', action: 'Tightened',
      fault_codes: [], parts_used: [], refrigerant: [] },
  }) };
  mockRows.mockReturnValue({ rows: [report, unitConflict, heldLink], loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  for (const id of ['setup', 'link']) {
    const card = within(screen.getByTestId('attention-' + id));
    expect(card.queryByTestId('attention-discard')).toBeNull();
    await fireEvent.press(card.getByRole('button', { name: 'Review unsent report' }));
    expect(mockReplace).toHaveBeenCalledWith({ pathname: '/sync/attention', params: { change: 'fix' } });
  }
  const saved = within(screen.getByTestId('attention-fix'));
  expect(saved.getByTestId('attention-discard')).toBeVisible();
  expect(saved.getByText(/Ac12/)).toBeVisible();
  expect(saved.queryByText(/earlier change/)).toBeNull();
  expect(saved.getByRole('button', { name: 'Copy report' })).toBeVisible();
  await fireEvent.press(saved.getByRole('button', { name: 'View job' }));
  expect(mockDismissTo).toHaveBeenCalledWith({ pathname: '/job/[id]', params: { id: 'office' } });
});

const priorRepair = {
  job_id: 'office', asset_id: 'unit', status: 'in_progress', confirmed_at: '2026-12-02T12:35:00Z',
  root_cause: 'Rattling cover', action: 'Secured cover',
};
const refusedReport = {
  ...refusedCancel, id: 'manual', last_status_code: 409, path: '/v1/jobs/office/close',
  body_json: JSON.stringify({ expected_asset_id: 'unit', expected_fix_count: 0, fix_record: { action: 'Changed mount' } }),
  server_current: JSON.stringify(priorRepair),
};

it.each([['in_progress', /job was reopened/i], ['closed', /job was already closed/i]] as const)(
  'compares the waiting report with the matching confirmation when the job status is %s', async (status, reason) => {
    const row = { ...refusedReport, server_current: JSON.stringify({ ...priorRepair, status, extra: 'Internal status' }) };
    mockRows.mockReturnValue({ rows: [row], loaded: true, failed: false });
    await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
    expect(screen.getByText(reason)).toBeVisible();
    await fireEvent.press(screen.getByTestId('attention-details'));
    expect(screen.getByText('Changed mount')).toBeVisible();
    expect(screen.getByText('Confirmed report')).toBeVisible();
    expect(screen.getByText('Secured cover')).toBeVisible();
    expect(screen.queryByText(/Internal status|in_progress/)).toBeNull();
    expect(screen.queryByTestId('attention-retry')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'View job' }));
    expect(mockDismissTo).toHaveBeenCalledWith({ pathname: '/job/[id]', params: { id: 'office' } });
  },
);

it.each([{ job_id: 'other' }, { asset_id: 'other' }, { status: 'unknown' }, { confirmed_at: 'invalid' }])(
  'ignores a mismatched or malformed confirmation %j', async change => {
    const row = { ...refusedReport, server_current: JSON.stringify({ ...priorRepair, ...change }) };
    mockRows.mockReturnValue({ rows: [row], loaded: true, failed: false });
    await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
    await fireEvent.press(screen.getByTestId('attention-details'));
    expect(screen.getByText('Changed mount')).toBeVisible();
    expect(screen.queryByText('Secured cover')).toBeNull();
    expect(screen.queryByRole('button', { name: 'View job' })).toBeNull();
  },
);

it('names each refused cancellation in the list and selects the matching one', async () => {
  const second = {
    ...refusedCancel, id: 'second', path: '/v1/jobs/kitchen/cancel', resource_id: 'kitchen',
    server_current: JSON.stringify({ id: 'kitchen', reported_fault: 'Freezer leak' }),
  };
  mockRows.mockReturnValue({ rows: [refusedCancel, second], loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><SyncStatus /></QueryClientProvider>);
  expect(screen.getByRole('button', { name: /Cancel a job.*Front desk called/ })).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: /Cancel a job.*Freezer leak/ }));
  expect(mockOpen).toHaveBeenCalledWith({ pathname: '/sync/attention', params: { change: 'second' } });
});

it.each([409, 412])('opens the original job after a %i cancellation conflict without retrying', async last_status_code => {
  mockRows.mockReturnValue({ rows: [{ ...refusedCancel, last_status_code }], loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  expect(screen.getByText(/cancellation.*discard/i)).toBeVisible();
  expect(screen.queryByTestId('attention-retry')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'View job' }));
  expect(mockDismissTo).toHaveBeenCalledWith({ pathname: '/job/[id]', params: { id: 'office' } });
  expect(mockRetry).not.toHaveBeenCalled();
});

it.each([{ last_status_code: 403 }, { resource_id: 'different' }])('keeps inaccessible or mismatched jobs out of review %j', async change => {
  mockRows.mockReturnValue({ rows: [{ ...refusedCancel, ...change }], loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  await fireEvent.press(screen.getByTestId('attention-details'));
  expect(screen.queryByText(/Front desk called/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'View job' })).toBeNull();
});

it('only suggests reconnecting to retry when a request can be retried', async () => {
  mockOnline.mockReturnValue(false);
  mockRows.mockReturnValue({ rows: [refusedCancel], loaded: true, failed: false });
  const client = testClient();
  const review = () => <QueryClientProvider client={client}><Attention /></QueryClientProvider>;
  const view = await render(review());
  expect(screen.queryByText(/Connect to try/)).toBeNull();
  expect(screen.getByText(/discard.*before cancelling again/i)).toBeVisible();
  mockRows.mockReturnValue({ rows: [refusedCancel, { ...refusedCancel, id: 'other', last_status_code: 422 }], loaded: true, failed: false });
  await view.rerender(review());
  expect(screen.getByTestId('attention-retry')).toBeDisabled();
  expect(screen.getByText(/Connect to try/)).toBeVisible();
});

it('recovers the refused correction and opens that diagnosis without replaying stale input', async () => {
  const change = {
    id: 'edit', status: 'needs_attention', last_status_code: 409, created_at: '2026-12-02T12:30:00Z',
    last_error: 'invalid_transition: The diagnosis has moved on since this was sent.',
    path: '/v1/sessions/visit/events', resource_id: 'visit',
    body_json: JSON.stringify({ kind: 'correction', payload: { replacement: { quantity: { value: 3.1, unit: 'uF' } } } }),
  };
  mockRows.mockReturnValue({ rows: [change], loaded: true, failed: false });
  mockCopy.mockResolvedValueOnce(true);
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  expect(screen.getByText('3.1 µF')).toBeTruthy();
  expect(screen.getByText(/Review the saved result/)).toBeTruthy();
  expect(screen.queryByTestId('attention-retry')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Copy correction' }));
  expect(mockCopy).toHaveBeenCalledWith('3.1 µF');
  expect(mockToast).toHaveBeenCalledWith('Correction copied', 'success');
  await fireEvent.press(screen.getByRole('button', { name: 'Open diagnosis' }));
  expect(mockDismissTo).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 'visit' } });
  expect(mockRetry).not.toHaveBeenCalled();
});

it('keeps a refused end request distinct from a successful ending and preserves the original note for copying', async () => {
  const change = {
    id: 'ending', status: 'needs_attention', last_status_code: 409, created_at: '2026-12-02T12:30:00Z',
    path: '/v1/sessions/visit/abandon', resource_id: 'visit',
    body_json: JSON.stringify({ reason: 'wrong_asset', note: 'Try the left office', event_id: 'internal' }),
  };
  mockRows.mockReturnValue({ rows: [change], loaded: true, failed: false });
  mockCopy.mockResolvedValueOnce(true);
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  expect(screen.getByText('End diagnosis')).toBeVisible();
  expect(screen.getByText('Wrong unit · Try the left office')).toBeVisible();
  await fireEvent.press(screen.getByTestId('attention-details'));
  expect(screen.getByText('Wrong unit')).toBeVisible();
  expect(screen.getByText('Try the left office')).toHaveProp('selectable', true);
  expect(screen.queryByText(/wrong_asset|internal/)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Copy note' }));
  expect(mockCopy).toHaveBeenCalledWith('Try the left office');
  expect(screen.getByRole('button', { name: 'Discard change' })).toBeEnabled();
  expect(mockRetry).not.toHaveBeenCalled();
});

it('warns if copying the only local copy of a refused note fails', async () => {
  const change = {
    id: 'note', status: 'needs_attention', last_status_code: 409, created_at: '2026-12-02T12:30:00Z',
    path: '/v1/sessions/visit/events', body_json: JSON.stringify({ kind: 'note', payload: { text: 'Valve replaced' } }),
  };
  mockRows.mockReturnValue({ rows: [change], loaded: true, failed: false });
  mockCopy.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('Permission denied'));
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  const copy = screen.getByRole('button', { name: 'Copy note' });
  await fireEvent.press(copy);
  await fireEvent.press(copy);
  expect(mockCopy).toHaveBeenCalledWith('Valve replaced');
  expect(mockToast).toHaveBeenCalledTimes(2);
  expect(mockToast).toHaveBeenNthCalledWith(1, expect.stringMatching(/Could not copy/), 'warning');
  expect(mockToast).toHaveBeenNthCalledWith(2, expect.stringMatching(/Could not copy/), 'warning');
});

it('warns and keeps sign-out available if the phone cannot clear its data', async () => {
  mockRows.mockReturnValue({ rows: [], loaded: true, failed: false });
  mockLeave.mockRejectedValueOnce(new Error('Storage unavailable'));
  await render(<QueryClientProvider client={testClient()}><SignOut /></QueryClientProvider>);
  await waitFor(() => expect(screen.getByTestId('confirm-sign-out')).toBeEnabled());
  await fireEvent.press(screen.getByTestId('confirm-sign-out'));
  expect(mockToast).toHaveBeenCalledWith(expect.any(String), 'warning');
  expect(screen.getByTestId('confirm-sign-out')).toBeEnabled();
});

it.each([undefined, 7])('shows evidence refused by the visit, with a retry only for an untargeted photo (step %s)', async step => {
  mockVisitPhoto.mockResolvedValue('file:///pending/held.jpg');
  mockOutbox.retry.mockResolvedValue(true);
  const shot = {
    ...visitShot, last_status_code: 409, last_error: 'invalid_transition: The diagnosis has moved on.',
    body_json: JSON.stringify({ id: 'shot', kind: 'photo', payload: { v: 1, key: 't/a/uploads/old', for_card_seq: step } }),
  };
  mockRows.mockReturnValue({ rows: [shot], loaded: true, failed: false });
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  expect(screen.queryByText(/changed on the server/)).toBeNull();
  expect(screen.getByText(/photo is still on this phone/i)).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: step ? 'View step photo' : 'View visit photo' }));
  expect(await screen.findByTestId('review-preview')).toHaveProp('source', { uri: 'file:///pending/held.jpg' });
  expect(mockVisitPhoto).toHaveBeenCalledWith('visit', 'shot', 'refused');
  expect(mockPhotoApi.readPhoto).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Close photo' }));
  if (step) {
    expect(screen.queryByTestId('attention-retry')).toBeNull();
  } else {
    await fireEvent.press(screen.getByTestId('attention-retry'));
    expect(mockOutbox.retry).toHaveBeenCalledWith('shot', undefined);
  }
});

it('corrects a rejected service check offline with a new decision and keeps a cancelled edit out of the queue', async () => {
  const body = JSON.stringify({ expected_asset_id: 'unit', expected_fix_count: 1, fix_record: {
    id: 'report', action: 'Secured cover', root_cause: 'Loose cover', notes: 'Verification: Test failed.\nInternal note',
    service_result: 'restored', accepted_brain_conclusion: false, fault_codes: [], parts_used: [], refrigerant: [],
  } });
  const refused = { ...refusedReport, body_json: body, idempotency_key: 'manual', last_status_code: 422,
    last_error: 'validation: Check the result.', server_current: null };
  mockRows.mockReturnValue({ rows: [refused], loaded: true, failed: false });
  mockOutbox.retry.mockResolvedValue(true);
  mockOnline.mockReturnValue(false);
  await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  const correct = () => fireEvent.press(screen.getByRole('button', { name: 'Correct service check' }));
  expect(screen.queryByTestId('attention-retry')).toBeNull();
  await correct();
  expect(screen.getByText('Secured cover')).toBeVisible();
  expect(screen.getByTestId('service-restored')).not.toBeChecked();
  const submit = () => screen.getByRole('button', { name: 'Save report offline' });
  expect(submit()).toBeDisabled();
  await fireEvent.press(screen.getByTestId('service-restored'));
  await fireEvent.changeText(screen.getByTestId('fix-verification'), 'Test failed.');
  expect(submit()).toBeDisabled();
  await fireEvent.press(screen.getByRole('button', { name: 'Close sheet' }));
  expect(mockOutbox.retry).not.toHaveBeenCalled();
  await correct();
  await fireEvent.press(screen.getByTestId('service-unverified'));
  expect(screen.getByTestId('fix-verification')).toHaveDisplayValue('');
  await fireEvent.changeText(screen.getByTestId('fix-verification'), 'Site closed');
  await fireEvent.press(screen.getByTestId('service-restored'));
  expect(screen.getByTestId('fix-verification')).toHaveDisplayValue('');
  await fireEvent.press(screen.getByTestId('service-unverified'));
  await fireEvent.press(submit());
  await waitFor(() => expect(mockOutbox.retry).toHaveBeenCalledWith('manual', {
    correction: { reviewed: body, result: 'unverified', verification: 'Site closed' },
  }));
  expect(mockOutbox.retry).toHaveBeenCalledTimes(1);
  expect(mockEngine.refreshCounts).toHaveBeenCalled();
});

it.each(['job', 'session'])('identifies the exact assigned %s in review and correction without the site address', async kind => {
  const manual = kind === 'job';
  const job = manual ? { ...assignedJob, status: 'open', session: null } : assignedJob;
  const row = { ...refusedReport, resource_id: manual ? job.id : 'visit', idempotency_key: 'manual',
    path: manual ? '/v1/jobs/job/close' : '/v1/sessions/visit/close', last_status_code: 422,
    last_error: 'validation: Check the result.', server_current: null,
    body_json: JSON.stringify({ ...(manual && { expected_asset_id: 'unit', expected_fix_count: 0 }), fix_record: {
      id: 'report', action: 'Secured cover', root_cause: 'Loose cover', notes: 'Verification: Test failed.',
      service_result: 'restored', accepted_brain_conclusion: !manual, fault_codes: [], parts_used: [], refrigerant: [],
    } }),
  };
  mockRows.mockReturnValue({ rows: [row], loaded: true, failed: false });
  mockVisits.mockResolvedValue([job]);
  const title = 'West Laundry · S/N AC-7';
  const view = await render(<QueryClientProvider client={testClient()}><Attention /></QueryClientProvider>);
  expect(await screen.findByText(title)).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Correct service check' }));
  // The original card stays mounted behind the correction sheet.
  expect(screen.getAllByText(title)).toHaveLength(2);
  expect(screen.getByText('Original report')).toBeVisible();
  expect(screen.queryByText(/Private driveway/)).toBeNull();
  await view.unmount();
  for (const patch of [{ assigned_to: 'other' }, { asset_id: 'other' }, { status: 'closed' },
    manual ? { fix_record_ids: ['prior'] } : { session: { ...assignedJob.session, job_id: 'other' } }]) {
    const saved = [{ ...job, ...patch }];
    mockVisits.mockResolvedValue(saved);
    const client = testClient();
    const mismatched = await render(<QueryClientProvider client={client}><Attention /></QueryClientProvider>);
    await waitFor(() => expect(client.getQueryData(['saved-visits', 'tech', 'me'])).toEqual(saved));
    expect(screen.queryByText(title)).toBeNull();
    await mismatched.unmount();
  }
});
