import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { Linking, Platform } from 'react-native';

import { ApiError } from '@/api/errors';
import JobDetailScreen from '@/app/job/[id]/index';
import { cardEvent } from '@/features/session/events';

const mockSubmit = jest.fn();
const mockCopy = jest.fn();
const mockSiteDrafts = jest.fn();
const mockVisit = jest.fn();
const mockSession = jest.fn();
jest.mock('@/features/session/useSessionLive', () => ({
  ...jest.requireActual('@/features/session/useSessionLive'),
  useSessionQuery: (id?: string) => mockSession(id),
}));
const mockReports = jest.fn();
const mockOnline = jest.fn();
const mockRefetchUnit = jest.fn();
const mockReadRepair = jest.fn();
const mockRepairIndex = jest.fn();
jest.mock('@/features/fix/repairDraftStore', () => ({
  ...jest.requireActual('@/features/fix/repairDraftStore'), readRepairDraft: (...args: unknown[]) => mockReadRepair(...args),
}));
const mockLabel = jest.fn();
const mockOutbox = { refusedLabel: mockLabel };
jest.mock('@/offline/files', () => ({
  fileExists: (file: string) => file === 'pending/capture.jpg',
  previewUri: (file: string) => 'file:///' + file,
}));
jest.mock('@/features/jobs/FollowUpLink', () => ({ FollowUpLink: () => null }));
jest.mock('@/features/jobs/queries', () => ({
  useSavedReports: () => mockReports(), useAsset: () => ({ refetch: mockRefetchUnit }),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: (...args: unknown[]) => mockCopy(...args) }));
const mockToast = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockRefetch = jest.fn();
jest.mock('expo-router', () => ({
  useIsFocused: () => true, Stack: { Screen: ({ options }: { options: { headerRight?: () => React.ReactNode } }) => options.headerRight?.() ?? null }, useLocalSearchParams: () => ({ id: 'job' }),
  router: { push: (path: unknown) => mockPush(path), back: () => mockBack(), canGoBack: () => false, replace: (path: string) => mockReplace(path) },
}));
jest.mock('@/api/ids', () => ({ uuidv7: () => 'mutation' }));
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ engine: { submit: mockSubmit }, outbox: mockOutbox }) }));
jest.mock('@/features/jobs/useJobScreen', () => ({
  useJobScreen: () => ({
    view: mockVisit(), rows: mockVisit().rows ?? [],
    actions: mockVisit().actions ?? (mockVisit().job.status === 'closed'
      ? { mine: true, open: false, identify: false, cancel: false }
      : { mine: true, open: true, start: true, identify: true, cancel: true }),
    query: { refetch: mockRefetch, isRefetching: false },
  }),
}));
jest.mock('@/features/assets/NameplatePhoto', () => ({
  NameplatePhoto: ({ uri }: { uri: string }) => {
    const { Image } = jest.requireActual('react-native');
    return <Image source={{ uri }} testID="review-label" />;
  },
}));
jest.mock('@/features/assets/AssetPicker', () => {
  const { Button } = jest.requireActual('react-native');
  return { AssetPicker: ({ visible, onPick }: { visible: boolean; onPick: (asset: { id: string }) => void }) =>
    visible ? <Button title="Select unit" onPress={() => { onPick({ id: 'unit' }); onPick({ id: 'unit' }); }} /> : null };
});
jest.mock('@/features/assets/siteDraft', () => ({ useSiteDrafts: () => mockSiteDrafts() }));
jest.mock('@/features/fix/repairIndex', () => ({ useRepairIndex: () => mockRepairIndex(), sessionDraftRoute: () => null }));
jest.mock('@/features/sync/SyncBanner', () => ({ SyncBanner: () => null }));
jest.mock('@/offline/network', () => ({ useOnline: () => mockOnline() }));
jest.mock('@/ui/Feedback', () => ({ ...jest.requireActual('@/ui/Feedback'), useToast: () => mockToast }));
jest.mock('@/auth/session', () => ({ useSignedIn: () => ({ user: { id: 'alex' }, tenant: { unit_system: 'imperial' } }) }));
jest.mock('@/features/library/ManualHelp', () => ({ ManualHelp: () => null }));
jest.mock('@/features/capture/PhotoViewer', () => ({}));
jest.mock('@/ui/Photo', () => ({ Photo: () => null }));
jest.mock('@/ui/Sheet', () => ({
  Sheet: ({ visible, children, footer, onClose }: { visible: boolean; children: ReactNode; footer: ReactNode; onClose: () => void }) => {
    const { Button } = jest.requireActual('react-native');
    return visible ? <><Button title="Close sheet" onPress={onClose} />{children}{footer}</> : null;
  },
}));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => ({
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: (value: number) => ({ value }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockSubmit.mockReset();
  mockReadRepair.mockReset().mockResolvedValue(null);
  mockRepairIndex.mockReset();
  mockOnline.mockReturnValue(true);
  mockSession.mockReturnValue({});
  mockReports.mockReturnValue({ data: new Map() });
  mockSiteDrafts.mockReturnValue({});
  mockVisit.mockReturnValue({ job: { id: 'job', version: 2, status: 'open', reported_fault: 'No cooling' } });
});

afterEach(() => { jest.restoreAllMocks(); });

it.each([
  ['android', 'geo:0,0?q='],
  ['ios', 'https://maps.apple.com/?q='],
] as const)('opens only the confirmed site on an explicit %s Maps tap', async (os, prefix) => {
  jest.replaceProperty(Platform, 'OS', os);
  const launch = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const address = '21 Long & Main #3';
  mockSiteDrafts.mockReturnValue({ data: { job: { name: 'Previous site', address: '31 Old St' } } });
  mockVisit.mockReturnValue({ job: {
    id: 'job', status: 'open', asset_id: 'unit', asset: { id: 'unit', site_address: address, site_name: 'Shop' },
  } });
  await render(<JobDetailScreen />);
  expect(screen.getByText(address)).toBeTruthy();
  expect(launch).not.toHaveBeenCalled();
  expect(mockCopy).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Open in Maps, ' + address }));
  expect(launch).toHaveBeenCalledWith(prefix + '21%20Long%20%26%20Main%20%233');
  expect(launch).toHaveBeenCalledTimes(1);
});

it('keeps the unsent address usable without a map app and handles a blocked clipboard', async () => {
  jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no handler'));
  const address = '19 Mill Street';
  mockSiteDrafts.mockReturnValue({ data: { job: { name: 'Bakery', address } } });
  mockCopy.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByRole('button', { name: /Open in Maps/ }));
  expect(mockToast).toHaveBeenCalledWith(expect.stringMatching(/copy the address/i), 'warning');
  const copy = screen.getByRole('button', { name: 'Copy address' });
  await fireEvent.press(copy);
  expect(mockToast).toHaveBeenCalledWith(expect.stringMatching(/couldn’t copy/i), 'warning');
  await fireEvent.press(copy);
  expect(mockCopy).toHaveBeenLastCalledWith(address, { android: { isSensitive: true } });
  expect(mockToast).toHaveBeenLastCalledWith('Address copied');
});

it('reads the selectable serial with the job and updates it when the unit changes offline', async () => {
  const unit = { manufacturer_text: 'Walkair', model_text: 'WT', site_name: 'Orchard Centre' };
  const job = { id: 'job', status: 'open', asset_id: 'a', asset: { ...unit, id: 'a', serial: 'WT-201' } };
  mockVisit.mockReturnValue({ job });
  const view = await render(<JobDetailScreen />);
  expect(screen.getByLabelText('Serial number WT-201')).toHaveProp('selectable', true);
  expect(screen.getAllByText('WT-201')).toHaveLength(1);
  mockOnline.mockReturnValue(false);
  mockVisit.mockReturnValue({ job, pendingAsset: { ...unit, id: 'b', serial: 'WT-203' } });
  await view.rerender(<JobDetailScreen />);
  expect(screen.queryByText(/WT-201/)).toBeNull();
  expect(screen.getByLabelText('Serial number WT-203')).toHaveProp('selectable', true);
  expect(screen.getAllByText('WT-203')).toHaveLength(1);
});

it('never directs a technician to the last unit when the new selection has no address', async () => {
  mockSiteDrafts.mockReturnValue({ data: { job: { name: 'Depot', address: '17 Old St' } } });
  mockVisit.mockReturnValue({
    job: { id: 'job', status: 'open', asset_id: 'old', asset: { id: 'old', site_address: '18 Old St' } },
    pendingAsset: { id: 'new', manufacturer_text: 'Example', model_text: 'AT-5', site_address: '   ' },
  });
  await render(<JobDetailScreen />);
  expect(screen.queryByRole('button', { name: /Open in Maps|Copy address/ })).toBeNull();
  expect(screen.queryByText(/Old St/)).toBeNull();
});

it('checks the linked diagnosis again when access changes before resuming it', async () => {
  const session = { id: 'visit', job_id: 'job', status: 'concluded', created_at: '2026-04-02T10:00:00Z' };
  mockVisit.mockReturnValue({ job: { id: 'job', status: 'in_progress', asset_id: 'unit', session } });
  const retry = jest.fn();
  mockSession.mockReturnValue({ error: new ApiError(403, null), refetch: retry });
  const view = await render(<JobDetailScreen />);
  expect(mockSession).toHaveBeenCalledWith('visit');
  expect(screen.getByText('Diagnosis unavailable')).toBeVisible();
  expect(screen.queryByText('Review conclusion')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Refresh job' }));
  expect(mockRefetch).toHaveBeenCalledTimes(1);
  expect(retry).toHaveBeenCalledTimes(1);

  mockSession.mockReturnValue({ data: { ...session, events: [] } });
  await view.rerender(<JobDetailScreen />);
  expect(screen.getByRole('button', { name: 'Review conclusion' })).toBeEnabled();
});

const ended = { id: 'visit', job_id: 'job', status: 'abandoned', step_count: 2, created_at: '2026-04-02T10:00:00Z' };
const ready = { id: 'job', status: 'in_progress', asset_id: 'unit', session: ended };
const endedLog = { ...ended, events: [{ id: 'last', kind: 'abandoned', seq: 3, payload: { v: 1, reason: 'other' } }] };
const logButton = () => screen.queryByRole('button', { name: /^View visit log/ });

it('opens the confirmed, read-only log from an open job without changing Start diagnosis', async () => {
  mockVisit.mockReturnValue({ job: ready });
  mockSession.mockReturnValue({ data: endedLog });
  const view = await render(<JobDetailScreen />);
  expect(mockSession).toHaveBeenCalledWith('visit');
  expect(screen.getByRole('button', { name: 'Start diagnosis' })).toBeEnabled();
  expect(screen.queryByText('Resume diagnosis')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /View visit log.*Diagnosis ended.*2 steps/ }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 'visit', history: 'show' } });

  mockOnline.mockReturnValue(false);
  await view.rerender(<JobDetailScreen />);
  expect(logButton()).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Diagnosis needs a connection' })).toBeDisabled();
  expect(mockSubmit).not.toHaveBeenCalled();
});

it('shows the reason for ending a diagnosis instead of labelling the start time as the end', async () => {
  const data = { ...ended, events: [
    { id: 'symptom', kind: 'symptom', seq: 1, payload: { text: 'No cooling' } },
    { id: 'stop', kind: 'abandoned', seq: 2, payload: { reason: 'wrong_asset' } },
  ] };
  mockVisit.mockReturnValue({ job: ready });
  mockSession.mockReturnValue({ data });
  await render(<JobDetailScreen />);
  expect(screen.getByRole('button', { name: 'View visit log, Diagnosis ended · Wrong unit · 2 steps' })).toBeEnabled();
});

it('explains how to recover an uncached ended log without taking over the new diagnosis action', async () => {
  mockVisit.mockReturnValue({ job: ready });
  const retry = jest.fn();
  mockSession.mockReturnValue({ error: new Error('retry'), refetch: retry, isError: true });
  mockOnline.mockReturnValue(false);
  const view = await render(<JobDetailScreen />);
  expect(screen.getByText(/Reconnect for the visit log/)).toBeVisible();
  expect(logButton()).toBeNull();
  mockOnline.mockReturnValue(true);
  await view.rerender(<JobDetailScreen />);
  await fireEvent.press(screen.getByRole('button', { name: /Retry visit log/ }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Start diagnosis' })).toBeEnabled();
  mockSession.mockReturnValue({ data: endedLog });
  await view.rerender(<JobDetailScreen />);
  expect(logButton()).toBeEnabled();
});

it('withholds an ended log after a denial or a mismatched copy and keeps the job available', async () => {
  mockVisit.mockReturnValue({ job: ready });
  mockSession.mockReturnValue({ data: endedLog });
  const view = await render(<JobDetailScreen />);
  expect(logButton()).toBeVisible();
  for (const state of [
    { error: new ApiError(403, null), data: endedLog },
    { data: { ...endedLog, job_id: 'other' } },
    { data: { ...endedLog, id: 'different' } },
    { data: { ...endedLog, status: 'active' } },
  ]) {
    mockSession.mockReturnValue(state);
    await view.rerender(<JobDetailScreen />);
    expect(logButton()).toBeNull();
    expect(screen.getByRole('button', { name: 'Start diagnosis' })).toBeEnabled();
    expect(screen.queryByText('Resume diagnosis')).toBeNull();
  }
});

it('does not load a previous log when the current visit is assigned elsewhere, ending or changing units', async () => {
  mockSession.mockReturnValue({ data: endedLog });
  for (const changes of [
    { actions: { open: false, mine: false } },
    { pendingAbandon: true, actions: { open: false, mine: true } },
    { pendingAsset: { id: 'new', pending: true } },
    { job: { ...ready, session: { ...ended, job_id: 'other' } } },
  ]) {
    mockVisit.mockReturnValue({ job: ready, ...changes });
    const view = await render(<JobDetailScreen />);
    expect(logButton()).toBeNull();
    expect(mockSession).not.toHaveBeenCalledWith('visit');
    await view.unmount();
  }
});

const earlier = { id: 'visit', job_id: 'job', reason: 'wrong_asset', ended_at: '2026-04-02T10:06:10Z' };
const next = { ...ended, id: 'next', status: 'active', step_count: 0 };
const restarted = { ...ready, session: next, ended_diagnoses: [earlier] };
const earlierLog = {
  ...ended, equipment_at_start: { id: 'old', manufacturer_text: 'Aurora', model_text: '48TC', serial: 'ORIGINAL-17' },
  events: [
    { id: 'issue', seq: 1, kind: 'symptom', payload: { v: 1, text: 'The old fan stopped', photo_keys: ['private'] } },
    { id: 'end', seq: 2, kind: 'abandoned', created_at: earlier.ended_at, payload: { v: 1, reason: 'wrong_asset', note: 'Try upstairs' } },
  ],
};

it('opens earlier evidence on demand without leaving the job or giving it live tools', async () => {
  mockVisit.mockReturnValue({ job: restarted });
  mockSession.mockImplementation(id => id === 'visit' ? { data: earlierLog } : {});
  const view = await render(<JobDetailScreen />);
  expect(mockSession).not.toHaveBeenCalledWith('visit');
  await fireEvent.press(screen.getByRole('button', { name: /^Earlier visit log, Wrong unit/ }));
  expect(screen.getByText('The old fan stopped')).toBeVisible();
  expect(screen.getByText('ORIGINAL-17')).toBeVisible();
  expect(screen.getByText('Try upstairs')).toBeVisible();
  expect(screen.getByRole('button', { name: 'View fault photo' })).toBeEnabled();
  expect(screen.queryByText('private')).toBeNull();
  expect(screen.queryByTestId('correct-last')).toBeNull();
  expect(mockPush).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Close sheet'));
  expect(screen.queryByText('ORIGINAL-17')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Resume diagnosis' }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: next.id } });
  expect(mockSubmit).not.toHaveBeenCalled();

  mockVisit.mockReturnValue({ job: restarted, actions: { mine: false, open: false } });
  await view.rerender(<JobDetailScreen />);
  expect(screen.queryByText('Earlier visit log')).toBeNull();
});

it('never opens a copy for a different visit, an active diagnosis or a refused log', async () => {
  mockVisit.mockReturnValue({ job: restarted });
  const retry = jest.fn();
  mockSession.mockReturnValue({ refetch: retry });
  mockOnline.mockReturnValue(false);
  const view = await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByText('Earlier visit log'));
  expect(screen.getByText(/Reconnect to load this visit log/)).toBeVisible();
  mockOnline.mockReturnValue(true);
  await view.rerender(<JobDetailScreen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Retry visit log' }));
  expect(retry).toHaveBeenCalledTimes(1);
  mockSession.mockImplementation(id => id === 'visit' ? { data: earlierLog } : {});
  await view.rerender(<JobDetailScreen />);
  expect(screen.getByText('ORIGINAL-17')).toBeVisible();

  for (const stale of [
    { data: earlierLog, error: new ApiError(403, null) },
    { data: { ...earlierLog, job_id: 'other' } },
    { data: { ...earlierLog, id: 'different' } },
    { data: { ...earlierLog, status: 'active' } },
  ]) {
    mockSession.mockImplementation(id => id === 'visit' ? stale : {});
    await view.rerender(<JobDetailScreen />);
    expect(screen.queryByText('Try upstairs')).toBeNull();
    expect(screen.queryByText('ORIGINAL-17')).toBeNull();
    expect(screen.getByText('Visit log unavailable')).toBeVisible();
  }
});

it('does not duplicate the latest ended diagnosis and distinguishes close-together older logs', async () => {
  mockVisit.mockReturnValue({ job: { ...ready, ended_diagnoses: [earlier] } });
  mockSession.mockReturnValue({ data: earlierLog });
  const view = await render(<JobDetailScreen />);
  expect(logButton()).toBeEnabled();
  expect(screen.queryByText('Earlier visit log')).toBeNull();
  mockVisit.mockReturnValue({ job: {
    ...ready, status: 'closed', ended_diagnoses: [
      earlier, { ...earlier, id: 'second' }, { ...earlier, id: 'idle', reason: 'idle_timeout' },
    ],
  } });
  mockSession.mockReturnValue({});
  await view.rerender(<JobDetailScreen />);
  expect(screen.queryByText('Wrong unit')).toBeNull();
  await fireEvent.press(screen.getByText('Earlier visit logs'));
  expect(screen.getByText(/1 of 2/)).toBeVisible();
  expect(screen.getByText(/2 of 2/)).toBeVisible();
  expect(screen.getByText('Ended after 7 days without activity')).toBeVisible();
  expect(screen.queryByText('Start diagnosis')).toBeNull();
});

it('allows the first check to stream, then refreshes a saved check when another phone advances the visit', async () => {
  const session = { id: 'visit', job_id: 'job', status: 'active', step_count: 1 };
  const job = { id: 'job', status: 'in_progress', asset_id: 'unit', session };
  const symptom = { seq: 1, kind: 'symptom', payload: { text: 'No cooling' } };
  const check = (step: number) => cardEvent({
    seq: step * 2, step_number: step, for_seq: step * 2 - 1, kind: 'ask',
    title: 'Fan', instruction: 'Is the fan turning?', safety: [], hypotheses: [], citations: [],
    unverified_claims: false, safety_added_by_server: false,
  });
  const refetch = jest.fn();
  mockVisit.mockReturnValue({ job });
  mockSession.mockReturnValue({ data: { ...session, events: [symptom] }, refetch });
  const view = await render(<JobDetailScreen />);
  expect(screen.getByRole('button', { name: 'Resume diagnosis' })).toBeEnabled();
  expect(refetch).not.toHaveBeenCalled();

  mockVisit.mockReturnValue({ job: { ...job, session: { ...session, step_count: 2 } } });
  mockSession.mockReturnValue({ data: { ...session, events: [symptom, check(1)] }, refetch });
  await view.rerender(<JobDetailScreen />);
  expect(screen.getByRole('button', { name: 'Update visit' })).toBeEnabled();
  expect(screen.queryByText('Resume diagnosis')).toBeNull();
  expect(refetch).toHaveBeenCalledWith({ cancelRefetch: false });

  const answer = { seq: 3, kind: 'answer', payload: { for_card_seq: 2, choice: 'Yes' } };
  mockSession.mockReturnValue({ data: { ...session, step_count: 2, events: [symptom, check(1), answer, check(2)] }, refetch });
  await view.rerender(<JobDetailScreen />);
  expect(screen.getByRole('button', { name: 'Resume diagnosis' })).toBeEnabled();
  expect(refetch).toHaveBeenCalledTimes(1);
});

it('shows the actual operation without a conflicting waiting badge online', async () => {
  mockVisit.mockReturnValue({
    job: { id: 'job', status: 'in_progress', asset_id: 'unit' }, pendingAbandon: true,
  });
  await render(<JobDetailScreen />);
  expect(screen.getByText('Ending diagnosis')).toBeTruthy();
  expect(screen.queryByText('Waiting to send')).toBeNull();
});

it('keeps a closed job readable when only its report is missing offline', async () => {
  mockOnline.mockReturnValue(false);
  mockVisit.mockReturnValue({ job: {
    id: 'job', status: 'closed', reported_fault: 'Freezer too warm', fix_record_id: 'r1',
    asset_id: 'unit', asset: { id: 'unit', manufacturer_text: 'Example', model_text: 'AR-2' },
  } });
  mockReports.mockReturnValue({ data: new Map([['r1', 'different-job']]) });
  const view = await render(<JobDetailScreen />);
  expect(screen.getByText('Freezer too warm')).toBeTruthy();
  expect(screen.getByTestId('job-primary')).toBeDisabled();
  expect(screen.getByTestId('job-primary')).toHaveTextContent('Reconnect for fix record');
  mockReports.mockReturnValue({ data: new Map([['r1', 'job']]) });
  await view.rerender(<JobDetailScreen />);
  expect(screen.getByTestId('job-primary')).toBeEnabled();
  expect(screen.getByTestId('job-primary')).toHaveTextContent('View fix record');
});

it('accepts one unit per selection even when the picker fires twice before it closes', async () => {
  mockSubmit.mockResolvedValue({ state: 'applied' });
  await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByTestId('choose-asset'));
  await fireEvent.press(screen.getByText('Select unit'));
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({
    path: '/v1/jobs/job', method: 'PATCH', ifMatch: '"2"', body: { asset_id: 'unit' },
  }), 'local');
  expect(mockRefetch).toHaveBeenCalledTimes(1);
});

it('leaves unit selection available after a local write fails', async () => {
  mockSubmit.mockRejectedValue(new Error('database full'));
  await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByTestId('choose-asset'));
  await fireEvent.press(screen.getByText('Select unit'));
  expect(mockToast).toHaveBeenCalledWith(expect.stringMatching(/couldn’t save the unit/i), 'warning');
  expect(mockRefetch).not.toHaveBeenCalled();
  mockSubmit.mockResolvedValue({ state: 'applied' });
  await fireEvent.press(screen.getByTestId('choose-asset'));
  await fireEvent.press(screen.getByText('Select unit'));
  expect(mockRefetch).toHaveBeenCalledTimes(1);
});

it('keeps a failed cancellation on screen and returns to Day after a successful retry from a direct link', async () => {
  mockSubmit.mockRejectedValueOnce(new Error('database full')).mockResolvedValueOnce({ state: 'queued' });
  await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Manage job' }));
  await fireEvent.press(screen.getByText('Cancel job'));
  await fireEvent.press(screen.getByTestId('confirm-cancel'));
  expect(screen.getByText(/couldn’t save the cancellation/i)).toBeTruthy();
  expect(mockReplace).not.toHaveBeenCalled();
  expect(mockBack).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('confirm-cancel'));
  expect(mockSubmit).toHaveBeenCalledTimes(2);
  expect(mockReplace).toHaveBeenCalledWith('/');
  expect(mockToast).not.toHaveBeenCalled();
});

it('identifies the selected cancelled visit by both times without needing to manage the job', async () => {
  mockVisit.mockReturnValue({ job: {
    ...mockVisit().job, status: 'cancelled', opened_at: '2026-12-13T03:30:04Z', closed_at: '2026-12-13T03:32:12Z',
  } });
  await render(<JobDetailScreen />);
  expect(screen.getByText('Opened 13 Dec 2026, 03:30:04')).toBeVisible();
  expect(screen.getByText('Cancelled 13 Dec 2026, 03:32:12')).toBeVisible();
  expect(screen.queryByText('Cancel job')).toBeNull();
});

it('shows the opening second on the job and its cancellation confirmation', async () => {
  mockVisit.mockReturnValue({ job: { ...mockVisit().job, opened_at: '2026-12-11T06:04:37.218Z' } });
  await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Manage job' }));
  expect(screen.getByText('Opened 11 Dec 2026, 06:04:37')).toBeVisible();
  await fireEvent.press(screen.getByText('Cancel job'));
  expect(screen.getByText('Opened 11 Dec 2026, 06:04:37')).toBeVisible();
});

it('confirms cancellation on Day only after a quick server receipt', async () => {
  mockSubmit.mockResolvedValueOnce({ state: 'applied' });
  await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Manage job' }));
  await fireEvent.press(screen.getByText('Cancel job'));
  await fireEvent.press(screen.getByTestId('confirm-cancel'));
  expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({ path: '/v1/jobs/job/cancel' }), { replyWithinMs: 1500 });
  expect(mockToast).toHaveBeenCalledWith('Job cancelled', 'success', 'next');
  expect(mockReplace).toHaveBeenCalledWith('/');
});

it.each([false, true])('opens the refused check from the matching job instead of a new editor, guided = %s', async guided => {
  const session = guided ? { id: 'visit', status: 'concluded', job_id: 'job', step_count: 1 } : null;
  const job = { id: 'job', status: guided ? 'in_progress' : 'open', asset_id: 'unit', session };
  const report = {
    id: 'saved', status: 'needs_attention', method: 'POST', last_status_code: 422, last_error: 'validation: Check the result.',
    idempotency_key: 'saved', resource_id: guided ? 'visit' : 'job',
    path: guided ? '/v1/sessions/visit/close' : '/v1/jobs/job/close',
    body_json: JSON.stringify({
      ...(!guided && { expected_asset_id: 'unit', expected_fix_count: 0 }),
      fix_record: { id: 'fix', root_cause: 'Loose grille', action: 'Secured grille', service_result: 'restored',
        notes: 'Verification: Test failed.', accepted_brain_conclusion: guided, fault_codes: [], parts_used: [], refrigerant: [] },
    }),
  };
  const actions = { mine: true, open: true, start: !guided, close: !guided };
  mockVisit.mockReturnValue({ job, actions, refusedReport: 'saved', rows: [report] });
  const view = await render(<JobDetailScreen />);
  expect(screen.getByTestId('job-primary')).toHaveTextContent('Open unsent report');
  expect(screen.queryByTestId('close-without-session')).toBeNull();
  await fireEvent.press(screen.getByTestId('job-primary'));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/sync/attention', params: { change: 'saved' } });
  const later = guided ? { session: { ...session, id: 'other' } } : { fix_record_ids: ['earlier'] };
  mockVisit.mockReturnValue({ job: { ...job, ...later }, actions, refusedReport: 'saved', rows: [report] });
  await view.rerender(<JobDetailScreen />);
  expect(screen.queryByText('Open unsent report')).toBeNull();
});

it('keeps a refused cancellation on its job without covering the review link', async () => {
  mockSubmit.mockResolvedValueOnce({ state: 'rejected', status: 409, message: 'Changed' });
  await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Manage job' }));
  await fireEvent.press(screen.getByText('Cancel job'));
  await fireEvent.press(screen.getByTestId('confirm-cancel'));
  expect(mockToast).not.toHaveBeenCalled();
  expect(mockBack).not.toHaveBeenCalled();
  expect(mockReplace).not.toHaveBeenCalled();
  expect(screen.queryByTestId('confirm-cancel')).toBeNull();
});

it('never leaves the next visit when an earlier cancellation finishes writing', async () => {
  let complete!: () => void;
  mockSubmit.mockReturnValue(new Promise(resolve => { complete = () => resolve({ state: 'queued', reason: 'sending' }); }));
  const view = await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Manage job' }));
  await fireEvent.press(screen.getByText('Cancel job'));
  await fireEvent.press(screen.getByTestId('confirm-cancel'));
  await view.unmount();
  await act(async () => { complete(); });
  expect(mockBack).not.toHaveBeenCalled();
  expect(mockReplace).not.toHaveBeenCalled();
  expect(mockToast).not.toHaveBeenCalled();
  expect(mockSubmit).toHaveBeenCalledTimes(1);
});

const entered = { id: 'provisional', manufacturer_text: 'Aurora', model_text: 'AR24', serial: 'Ac12', site_id: 'a', nameplate_photo_key: 'private/photo' };
const onFile = { id: 'unit', manufacturer_text: 'AURORA', model_text: 'AR20', serial: 'Ac12', site_id: 'b', site_name: 'Lake Clinic',
  site_address: '10 South Way', voltage: '208 V', version: 1, has_manuals: false };
const myJob = { id: 'job', assigned_to: 'alex', status: 'open', version: 2, reported_fault: 'Rattling' };
function pendingEquipment(report: boolean, preview?: unknown) {
  const common = { method: 'POST', resource_id: 'job', status: 'needs_attention', last_status_code: 424 };
  const rows = [
    { ...common, id: 'create', seq: 1, path: '/v1/assets', last_status_code: 409, body_json: JSON.stringify(entered),
      server_current: JSON.stringify(onFile) },
    { ...common, id: 'link', seq: 2, unit_preview_json: JSON.stringify(preview), method: 'PATCH', path: '/v1/jobs/job', body_json: '{"asset_id":"provisional"}', if_match: '"2"' },
    ...report ? [{ ...common, id: 'close', seq: 3, path: '/v1/jobs/job/close',
      body_json: JSON.stringify({ expected_asset_id: 'provisional', expected_fix_count: 0, fix_record: {
        id: 'report', root_cause: 'Split mount', action: 'Replaced mount', notes: 'Checked grille', accepted_brain_conclusion: false,
        fault_codes: ['E1'], parts_used: [{ part_number: 'F211', quantity: 1 }], refrigerant: [],
      } }) }] : [],
  ];
  mockSiteDrafts.mockReturnValue({ data: { job: { kind: 'new', name: 'Bay Office', address: 'First Street' } } });
  mockVisit.mockReturnValue({ job: myJob, rows });
  mockRefetch.mockResolvedValue({ data: myJob });
  mockRefetchUnit.mockResolvedValue({ data: onFile });
  mockLabel.mockResolvedValue('pending/capture.jpg');
  mockSubmit.mockResolvedValue({ state: 'queued', reason: 'sending' });
}

it('compares the site saved during identification, including its address if names overlap', async () => {
  pendingEquipment(false, { ...entered, site_name: 'Lake Clinic', site_address: '14 North Way' });
  await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByTestId('job-primary'));
  expect(screen.getByText('10 South Way')).toBeVisible();
  expect(screen.getByText(/instead of Lake Clinic, 14 North Way/)).toBeVisible();
  expect(screen.queryByText(/instead of Bay Office/)).toBeNull();
  expect(mockSubmit).not.toHaveBeenCalled();
});

it.each([{ id: 'other' }, { site_id: 'other' }, { serial: 'Other' }, { manufacturer_text: 'Other' }, { model_text: 'Other' }])(
  'ignores site information from an unrelated selection %j', async other => {
    pendingEquipment(false, { ...entered, site_name: 'Unrelated place', ...other });
    await render(<JobDetailScreen />);
    await fireEvent.press(screen.getByTestId('job-primary'));
    expect(screen.queryByText(/Unrelated place/)).toBeNull();
    expect(screen.getByText(/instead of Bay Office/)).toBeVisible();
  },
);

it.each([false, true])('checks the matching unit and job before replacing the failed setup with report = %s', async report => {
  pendingEquipment(report);
  await render(<JobDetailScreen />);
  const review = screen.getByTestId('job-primary');
  expect(review).toHaveTextContent('Review matching unit');
  expect(mockRefetchUnit).not.toHaveBeenCalled();
  await fireEvent.press(review);
  expect(mockRefetchUnit).toHaveBeenCalledTimes(1);
  expect(mockRefetch).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/The model you entered is AR24.*AR20/)).toBeVisible();
  expect(screen.getByText(/Lake Clinic.*Ac12/)).toBeVisible();
  expect(screen.getByText(/instead of Bay Office/)).toBeVisible();
  expect(screen.getByText(/remove.*label photo/i)).toBeVisible();
  expect(mockLabel).toHaveBeenCalledWith('job', 'create');
  expect(screen.getByTestId('review-label')).toHaveProp('source', { uri: 'file:///pending/capture.jpg' });
  expect(screen.queryByText('Replaced mount') !== null).toBe(report);
  expect(screen.queryByText(/F211/) !== null).toBe(report);
  expect(mockSubmit).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Close sheet' }));
  expect(screen.queryByText(/Lake Clinic.*Ac12/)).toBeNull();
  expect(mockSubmit).not.toHaveBeenCalled();
  await fireEvent.press(review);
  await fireEvent.press(screen.getByRole('button', { name: report ? 'Use unit and keep draft' : 'Use this unit' }));
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({
    resourceId: 'job', id: 'mutation', idempotencyKey: 'mutation', path: '/v1/jobs/job', method: 'PATCH', ifMatch: '"2"',
    body: { asset_id: 'unit' }, unitPreview: onFile,
    replaceUnit: { creation: 'create', link: 'link', ...report ? { report: 'close' } : {} },
  }), 'local');
});

it.each(['offline', 'disconnected', 'refused', 'job changed', 'job assigned', 'unit changed', 'different ID'])(
  'keeps the unsent work when checking the duplicate fails because of %s', async reason => {
    pendingEquipment(true);
    if (reason === 'offline') mockOnline.mockReturnValue(false);
    if (reason === 'disconnected') mockRefetchUnit.mockResolvedValue({ data: { ...onFile, _offline: { savedAt: 'old' } } });
    if (reason === 'refused') mockRefetchUnit.mockResolvedValue({ isError: true, data: onFile });
    if (reason === 'job changed') mockRefetch.mockResolvedValue({ data: { ...myJob, version: 3 } });
    if (reason === 'job assigned') mockRefetch.mockResolvedValue({ data: { ...myJob, assigned_to: 'another' } });
    if (reason === 'unit changed') mockRefetchUnit.mockResolvedValue({ data: { ...onFile, serial: 'AC12' } });
    if (reason === 'different ID') mockRefetchUnit.mockResolvedValue({ data: { ...onFile, id: 'other' } });
    await render(<JobDetailScreen />);
    await fireEvent.press(screen.getByTestId('job-primary'));
    expect(screen.queryByRole('button', { name: /Use unit/ })).toBeNull();
    expect(screen.queryByText(/Lake Clinic.*Ac12/)).toBeNull();
    expect(screen.getByText(/reconnect|couldn’t check|changed since/i)).toBeVisible();
    expect(mockSubmit).not.toHaveBeenCalled();
    if (reason === 'offline') expect(mockRefetchUnit).not.toHaveBeenCalled();
  },
);

it('keeps unfinished notes readable offline after discarding a refused unit, until reassignment', async () => {
  mockOnline.mockReturnValue(false);
  mockVisit.mockReturnValue({ job: myJob });
  mockRepairIndex.mockReturnValue({ job: { job: 'manual' }, session: {} });
  const form = { root_cause: 'Loose mount', action: 'Waiting on parts', fault_codes: [], pendingCode: 'e7', parts: [],
    refrigerant: [{ key: 'r', refrigerant: 'R-410A', recovered: '0', charged: '0,25' }] };
  mockReadRepair.mockResolvedValue({ status: 'changed', form, after: null });
  const client = new QueryClient();
  const view = () => <QueryClientProvider client={client}><JobDetailScreen /></QueryClientProvider>;
  const result = await render(view());
  expect(screen.getByTestId('job-primary')).toHaveTextContent('Scan the nameplate');
  expect(mockReadRepair).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('View repair draft'));
  expect(await screen.findByText('Waiting on parts')).toBeVisible();
  expect(screen.getByText(/0,25 lb charged/)).toBeVisible();
  expect(screen.getByText('e7')).toBeVisible();
  expect(screen.queryByTestId('submit-fix')).toBeNull();
  expect(screen.queryByText('Discard draft')).toBeNull();
  expect(mockReadRepair).toHaveBeenCalledWith(undefined, 'alex', expect.objectContaining({ kind: 'job', id: 'job', assetId: null }));
  await fireEvent.press(screen.getByText('Close sheet'));
  expect(screen.queryByText('Waiting on parts')).toBeNull();
  mockReadRepair.mockRejectedValueOnce(new Error('read failed'));
  await fireEvent.press(screen.getByText('View repair draft'));
  await fireEvent.press(await screen.findByText('Try again'));
  expect(await screen.findByText('Waiting on parts')).toBeVisible();
  mockVisit.mockReturnValue({ job: { ...myJob, assigned_to: 'other' }, actions: { mine: false, open: false, identify: false } });
  await result.rerender(view());
  expect(screen.queryByText('View repair draft')).toBeNull();
  expect(screen.queryByText('Waiting on parts')).toBeNull();
  expect(mockSubmit).not.toHaveBeenCalled();
  client.clear();
});

it('shows the actual unfinished report before switching the draft to the matching unit', async () => {
  pendingEquipment(false);
  mockRepairIndex.mockReturnValue({ job: { job: 'manual' }, session: {} });
  const form = { root_cause: 'Loose mount', action: 'Waiting on parts', fault_codes: [], pendingCode: 'E7', parts: [],
    refrigerant: [{ key: 'r', refrigerant: 'R-410A', recovered: '0', charged: '0,25' }] };
  mockReadRepair.mockResolvedValue({ status: 'ready', form, after: null });
  await render(<JobDetailScreen />);
  expect(screen.getByTestId('job-primary')).toHaveTextContent('Review matching unit');
  await fireEvent.press(screen.getByTestId('job-primary'));
  expect(screen.getByText('Waiting on parts')).toBeVisible();
  expect(screen.getByText(/0,25 lb/)).toBeVisible();
  expect(screen.getByText('E7')).toBeVisible();
  expect(mockSubmit).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('confirm-matching-unit'));
  expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({
    replaceUnit: { creation: 'create', link: 'link', draft: form },
  }), 'local');
});

it('waits for the saved label before offering to remove it', async () => {
  pendingEquipment(false);
  let provide!: (uri: string) => void;
  mockLabel.mockReturnValueOnce(new Promise(resolve => { provide = resolve; }));
  await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByTestId('job-primary'));
  expect(screen.queryByTestId('confirm-matching-unit')).toBeNull();
  await act(async () => { provide('pending/capture.jpg'); });
  expect(screen.getByTestId('review-label')).toBeVisible();
  expect(screen.getByTestId('confirm-matching-unit')).toBeVisible();
});

it('asks for a manual check when the captured label no longer exists', async () => {
  pendingEquipment(true);
  mockLabel.mockResolvedValue('pending/lost.jpg');
  await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByTestId('job-primary'));
  expect(screen.queryByTestId('review-label')).toBeNull();
  expect(screen.getByText(/check the label on the unit/i)).toBeVisible();
  expect(screen.queryByText(/removes the local label photo/)).toBeNull();
  expect(mockSubmit).not.toHaveBeenCalled();
});

it('withholds the previous match while both records refresh after losing signal', async () => {
  pendingEquipment(true);
  const view = await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByTestId('job-primary'));
  expect(screen.getByTestId('confirm-matching-unit')).toBeVisible();
  mockOnline.mockReturnValue(false);
  await view.rerender(<JobDetailScreen />);
  expect(screen.queryByTestId('confirm-matching-unit')).toBeNull();
  let refreshed!: (answer: unknown) => void;
  mockRefetchUnit.mockReturnValueOnce(new Promise(resolve => { refreshed = resolve; }));
  mockOnline.mockReturnValue(true);
  await view.rerender(<JobDetailScreen />);
  expect(screen.queryByTestId('confirm-matching-unit')).toBeNull();
  await act(async () => { refreshed({ data: { ...onFile, serial: 'Another' } }); });
  expect(screen.getByText(/changed since/)).toBeVisible();
  expect(screen.queryByTestId('confirm-matching-unit')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.getByTestId('confirm-matching-unit')).toBeVisible();
  expect(mockSubmit).not.toHaveBeenCalled();
});
