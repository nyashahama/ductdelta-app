import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { AppState, Dimensions, Platform } from 'react-native';

import { ApiError, NetworkError } from '@/api/errors';
import StartDiagnosis from '@/app/job/[id]/start';

import { VoiceIssue } from './VoiceIssue';

const mockGuard = jest.fn();
const mockAllow = jest.fn();
const mockFocused = jest.fn(() => true);
const mockStart = jest.fn();
const mockRefresh = jest.fn();
const mockLiveJob = jest.fn();
const mockVisit = jest.fn();
const mockSubmit = jest.fn();
const mockUUID = jest.fn();
const otherVisit = { id: 'already', job_id: 'job', status: 'active' };
const mockRemember = jest.fn();
const mockStore = {};
const mockPush = jest.fn();
const mockCarry = jest.fn();
const mockTranscript = jest.fn();
const mockUpload = jest.fn();
const mockRemove = jest.fn();
const mockReplace = jest.fn();
const mockDismiss = jest.fn();
const mockApi = {};
const mockClip = { uri: 'file:///issue.m4a', durationMs: 2000 };
const mockJob = { id: 'job', status: 'open', assigned_to: 'tech', asset_id: 'unit', reported_fault: 'Warm air', asset: { id: 'unit', site_name: 'Harbor View Dental', has_manuals: true, model_text: '48TC', manufacturer_text: 'Aurora' } };

jest.mock('expo-router', () => ({
  useIsFocused: () => mockFocused(),
  usePreventRemove: (active: boolean, request: unknown) => { mockGuard(active, request); return mockAllow; },
  Stack: { Screen: () => null }, useLocalSearchParams: () => ({ id: 'job' }),
  router: { dismissTo: (path: unknown) => mockDismiss(path), push: (path: unknown) => mockPush(path), replace: (path: string) => mockReplace(path) },
}));
jest.mock('expo-file-system', () => ({ File: class { size = 2345; } }));
jest.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ isSuccess: false }),
  useQueryClient: () => ({ setQueryData: jest.fn(), invalidateQueries: jest.fn(), removeQueries: jest.fn() }),
}));
jest.mock('@/auth/session', () => ({ useApi: () => mockApi, useSession: () => ({ api: mockApi }), useSignedIn: () => ({ user: { id: 'tech', role: 'tech' } }) }));
jest.mock('@/features/fix/repairDraftStore', () => ({ carrySymptom: (...args: unknown[]) => mockCarry(...args) }));
jest.mock('@/api/ids', () => ({ uuidv7: () => mockUUID() }));
jest.mock('@/features/session/useSessionLive', () => ({ useSessionQuery: () => mockVisit() }));
jest.mock('@/config', () => ({ voiceSupported: true }));
jest.mock('@/api/endpoints', () => ({
  startSession: (...args: unknown[]) => mockStart(...args),
  transcribeSymptom: (...args: unknown[]) => mockTranscript(...args),
}));
jest.mock('@/features/jobs/useJobScreen', () => ({ useJobScreen: () => ({ ...mockLiveJob(), query: { refetch: mockRefresh } }) }));
jest.mock('react-native-gesture-handler', () => ({ GestureHandlerRootView: jest.requireActual('react-native').View }));
jest.mock('@/features/library/ZoomableImage', () => {
  const { Image } = jest.requireActual('react-native');
  return { ZoomableImage: ({ source, label }: { source: { uri: string }; label: string }) =>
    <Image accessibilityLabel={label} testID="preview" source={source} /> };
});
jest.mock('@/features/capture/FramedCamera', () => {
  const { Button } = jest.requireActual('react-native');
  let counter = 0;
  return { FramedCamera: ({ onCaptured }: { onCaptured: (value: object) => void }) =>
    <Button title="Take test photo" onPress={() => {
      const id = ++counter;
      onCaptured({ localUri: `file:///${id}.jpg`, localRef: `local://${id}`, previewUri: `file:///${id}.jpg` });
    }} /> };
});
jest.mock('@/features/capture/useTemporaryPhotos', () => ({ useTemporaryPhotos: jest.fn() }));
jest.mock('@/features/capture/photo', () => ({ uploadNow: (...args: unknown[]) => mockUpload(...args) }));
jest.mock('@/features/session/TalkButton', () => {
  const { Button } = jest.requireActual('react-native');
  return { TalkButton: ({ onRecorded }: { onRecorded: (clip: typeof mockClip) => void }) =>
    <Button testID="talk" title="Describe by voice" onPress={() => onRecorded(mockClip)} /> };
});
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ store: mockStore, engine: { submit: mockSubmit } }) }));
jest.mock('@/offline/receipts', () => ({ rememberSessionStart: (...args: unknown[]) => mockRemember(...args) }));
jest.mock('@/offline/files', () => ({ deleteFiles: (uris: string[]) => mockRemove(uris) }));
jest.mock('@/offline/network', () => ({ useOnline: () => true }));
jest.mock('@/ui/reveal', () => ({ revealInForm: jest.fn() }));
jest.mock('@/ui/Photo', () => ({ Photo: () => null }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/haptics', () => ({ haptics: { tap: jest.fn(), press: jest.fn(), success: jest.fn(), error: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => {
  const View = jest.requireActual('react-native').View;
  const transition = { duration: () => transition, reduceMotion: () => transition, springify: () => transition,
    damping: () => transition, stiffness: () => transition };
  return { createAnimatedComponent: (component: unknown) => component, View, SlideInDown: transition, ReduceMotion: { System: 'system' },
    useSharedValue: () => ({ set: jest.fn() }), useReducedMotion: () => true, useAnimatedStyle: () => ({}) };
});

beforeEach(() => {
  jest.clearAllMocks();
  mockFocused.mockReturnValue(true);
  mockRefresh.mockResolvedValue({ isSuccess: false });
  mockLiveJob.mockReturnValue({ view: { job: mockJob }, rows: [] });
  let id = 0;
  mockUUID.mockImplementation(() => ++id === 1 ? 'started' : `event-${id}`);
  mockSubmit.mockResolvedValue({ state: 'queued', reason: 'sending' });
  mockVisit.mockReturnValue({ data: { ...otherVisit, events: [{ kind: 'symptom', payload: { text: 'Fan stopped' } }] } });
  mockJob.asset.has_manuals = true;
  mockUpload.mockReset().mockResolvedValue('clip-key');
  mockCarry.mockResolvedValue({ kind: 'ready' });
  mockTranscript.mockResolvedValue({ text: 'A faint click', confidence: 0.97 });
  mockRemember.mockResolvedValue('saved');
  mockStart.mockResolvedValue({ session: { id: 'started' } });
});

afterEach(() => jest.restoreAllMocks());

it('keeps an edited symptom on Back until the technician chooses to discard it', async () => {
  const repeat = jest.fn();
  await render(<StartDiagnosis />);
  expect(mockGuard.mock.calls.at(-1)?.[0]).toBe(false);
  await fireEvent.changeText(screen.getByTestId('symptom'), 'Stops after lunch');
  expect(mockGuard.mock.calls.at(-1)?.[0]).toBe(true);
  await act(async () => mockGuard.mock.calls.at(-1)?.[1]({ repeat }));
  expect(screen.getByText('Discard changes to this issue?')).toBeVisible();
  await fireEvent.press(screen.getByText('Keep editing'));
  expect(screen.getByDisplayValue('Stops after lunch')).toBeVisible();
  expect(repeat).not.toHaveBeenCalled();
  await act(async () => mockGuard.mock.calls.at(-1)?.[1]({ repeat }));
  await fireEvent.press(screen.getByText('Discard changes'));
  expect(repeat).toHaveBeenCalledTimes(1);
  expect(mockGuard.mock.calls.at(-1)?.[0]).toBe(false);
  expect(mockStart).not.toHaveBeenCalled();
});

it('protects a recording even when the words did not change and lets a confirmed diagnosis open', async () => {
  mockTranscript.mockResolvedValueOnce({ text: mockJob.reported_fault, confidence: 0.99 });
  await render(<StartDiagnosis />);
  await fireEvent.press(screen.getByTestId('talk'));
  await fireEvent.press(screen.getByText('Replace issue'));
  expect(screen.getByDisplayValue(mockJob.reported_fault)).toBeVisible();
  expect(mockGuard.mock.calls.at(-1)?.[0]).toBe(true);
  await fireEvent.press(screen.getByTestId('start-session'));
  expect(mockAllow).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockGuard.mock.calls.at(-1)?.[0]).toBe(false);
});

it('waits for both local records before navigating to a confirmed start', async () => {
  let saved!: (value: string) => void;
  mockRemember.mockReturnValueOnce(new Promise<string>(resolve => { saved = resolve; }));
  await render(<StartDiagnosis />);
  await fireEvent.press(screen.getByTestId('start-session'));
  expect(mockRemember).toHaveBeenCalledWith(expect.anything(), mockStore, 'tech', mockJob,
    { session: { id: 'started' } }, expect.anything());
  expect(mockReplace).not.toHaveBeenCalled();
  await act(async () => saved('saved'));
  expect(mockReplace).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 'started' } });
});

it('reviews an existing diagnosis and saves words and completed photos together before leaving', async () => {
  mockStart.mockResolvedValueOnce({ session: otherVisit });
  mockSubmit.mockRejectedValueOnce(new Error('storage full'));
  await render(<StartDiagnosis />);
  await fireEvent.changeText(screen.getByTestId('symptom'), 'Vibration after lunch');
  await attachFaultPhoto();
  await fireEvent.press(screen.getByTestId('start-session'));
  expect(mockReplace).not.toHaveBeenCalled();
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(screen.getByText('Fan stopped')).toBeVisible();
  expect(screen.getByText('Vibration after lunch')).toBeVisible();
  expect(mockGuard.mock.calls.at(-1)?.[0]).toBe(true);
  await fireEvent.press(screen.getByText('Add to visit log'));
  expect(mockReplace).not.toHaveBeenCalled();
  expect(screen.getByText('Vibration after lunch')).toBeVisible();
  expect(screen.getByText(/Check storage on this phone/)).toBeVisible();
  let saved!: () => void;
  mockSubmit.mockReturnValueOnce(new Promise(resolve => { saved = () => resolve({ state: 'queued' }); }));
  await fireEvent.press(screen.getByText('Add to visit log'));
  expect(mockReplace).not.toHaveBeenCalled();
  expect(mockSubmit).toHaveBeenCalledTimes(2);
  const [change, wait] = mockSubmit.mock.calls[1];
  expect(wait).toBe('local');
  expect(change).toMatchObject({
    resourceId: 'already', path: '/v1/sessions/already/events', method: 'POST',
    body: { kind: 'photo', payload: { v: 1, key: 'clip-key' } },
    attachments: [{ uploadedKey: 'clip-key' }],
    before: [{ path: '/v1/sessions/already/events', body: { kind: 'note', payload: { v: 1, text: 'Vibration after lunch' } } }],
  });
  expect(change.id).not.toBe(change.before[0].id);
  expect(change.body.payload).not.toHaveProperty('for_card_seq');
  expect(mockUpload).toHaveBeenCalledTimes(1);
  await act(async () => saved());
  expect(mockReplace).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 'already' } });
});

it('reuses the same start and completed upload if the reply and job refresh were both lost', async () => {
  mockStart.mockRejectedValueOnce(new NetworkError('lost'));
  await render(<StartDiagnosis />);
  await attachFaultPhoto();
  const start = screen.getByTestId('start-session');
  await fireEvent.press(start);
  expect(mockReplace).not.toHaveBeenCalled();
  await fireEvent.press(start);
  expect(mockStart).toHaveBeenCalledTimes(2);
  expect(mockUpload).toHaveBeenCalledTimes(1);
  expect(mockStart.mock.calls[1][1]).toEqual(mockStart.mock.calls[0][1]);
  expect(mockReplace).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 'started' } });
});

it('adds only the changed note after an earlier start already saved the photos', async () => {
  mockStart.mockRejectedValueOnce(new NetworkError('lost'));
  const session = { ...otherVisit, id: 'started' };
  mockStart.mockResolvedValueOnce({ session });
  mockVisit.mockReturnValue({ data: { ...session, events: [
    { kind: 'symptom', payload: { text: mockJob.reported_fault, photo_keys: ['clip-key'] } },
  ] } });
  await render(<StartDiagnosis />);
  await attachFaultPhoto();
  const start = screen.getByTestId('start-session');
  await fireEvent.press(start);
  await fireEvent.changeText(screen.getByTestId('symptom'), 'Changed words');
  await fireEvent.press(start);
  expect(mockStart.mock.calls[1][1].id).not.toBe(mockStart.mock.calls[0][1].id);
  expect(mockUpload).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByText('Add to visit log'));
  const [change] = mockSubmit.mock.calls[0];
  expect(change).toMatchObject({ before: [], body: { kind: 'note', payload: { text: 'Changed words' } } });
  expect(change.attachments).toBeUndefined();
});

it.each(['started', 'already'])('checks whose start succeeded when only the job can be recovered (%s)', async id => {
  mockStart.mockRejectedValueOnce(new NetworkError('lost'));
  mockRefresh.mockResolvedValueOnce({ isSuccess: true, data: { ...mockJob, session: { ...otherVisit, id } } });
  await render(<StartDiagnosis />);
  await fireEvent.changeText(screen.getByTestId('symptom'), 'Rattling outside');
  await fireEvent.press(screen.getByTestId('start-session'));
  if (id === 'already') {
    expect(mockReplace).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Open without adding'));
    await fireEvent.press(screen.getByText('Back to review'));
    expect(screen.getByText('Rattling outside')).toBeVisible();
    await fireEvent.press(screen.getByText('Open without adding'));
    await fireEvent.press(screen.getByText('Discard changes'));
  }
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id } });
});

it.each([{ status: 'closed' }, { status: 'concluded' }, { job_id: 'unrelated' }])(
  'never attaches an issue when the existing session no longer matches an active visit (%j)', async change => {
    mockStart.mockResolvedValueOnce({ session: otherVisit });
    mockVisit.mockReturnValue({ data: { ...otherVisit, ...change, events: [] } });
    await render(<StartDiagnosis />);
    await fireEvent.changeText(screen.getByTestId('symptom'), 'Vibration after lunch');
    await fireEvent.press(screen.getByTestId('start-session'));
    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.getByText('Vibration after lunch')).toBeVisible();
    expect(screen.queryByText('Add to visit log')).toBeNull();
    expect(mockSubmit).not.toHaveBeenCalled();
  },
);

it.each(['pending close', 'pending abandonment', 'replacement', 'assignment'])(
  'does not offer to add observations after a change to the reviewed visit (%s)', async change => {
    mockStart.mockResolvedValueOnce({ session: otherVisit });
    await render(<StartDiagnosis />);
    await fireEvent.changeText(screen.getByTestId('symptom'), 'Vibrates');
    await fireEvent.press(screen.getByTestId('start-session'));
    expect(screen.getByText('Add to visit log')).toBeVisible();
    const job = { ...mockJob, session: { ...otherVisit, id: change === 'replacement' ? 'replacement' : otherVisit.id },
      assigned_to: change === 'assignment' ? 'someone-else' : 'tech' };
    const verb = change === 'pending close' ? 'close' : 'abandon';
    const rows = change.startsWith('pending') ? [
      { id: 'end', method: 'POST', path: `/v1/sessions/already/${verb}`, resource_id: 'already', status: 'pending' },
    ] : [];
    mockLiveJob.mockReturnValue({ view: { job }, rows });
    // A newly active session must not inherit the decision about the first.
    mockVisit.mockReturnValue({ data: { ...job.session, events: [{ kind: 'symptom', payload: { text: 'New fan' } }] } });
    await screen.rerender(<StartDiagnosis />);
    expect(screen.queryByText('Add to visit log')).toBeNull();
    expect(mockSubmit).not.toHaveBeenCalled();
  },
);

it('returns to the job if a start reply is no longer current', async () => {
  mockRemember.mockResolvedValueOnce('changed');
  await render(<StartDiagnosis />);
  await fireEvent.press(screen.getByTestId('start-session'));
  expect(mockDismiss).toHaveBeenCalledWith({ pathname: '/job/[id]', params: { id: mockJob.id } });
  expect(mockStart).toHaveBeenCalledTimes(1);
});

it('only protects the visible issue and removes the warning when the text is restored', async () => {
  await render(<StartDiagnosis />);
  await fireEvent.changeText(screen.getByTestId('symptom'), 'Frost on coil');
  expect(mockGuard.mock.calls.at(-1)?.[0]).toBe(true);
  mockFocused.mockReturnValue(false);
  await screen.rerender(<StartDiagnosis />);
  expect(mockGuard.mock.calls.at(-1)?.[0]).toBe(false);
  mockFocused.mockReturnValue(true);
  mockRefresh.mockResolvedValue({ isSuccess: false });
  mockLiveJob.mockReturnValue({ view: { job: mockJob }, rows: [] });
  let id = 0;
  mockUUID.mockImplementation(() => ++id === 1 ? 'started' : `event-${id}`);
  mockSubmit.mockResolvedValue({ state: 'queued', reason: 'sending' });
  mockVisit.mockReturnValue({ data: { ...otherVisit, events: [{ kind: 'symptom', payload: { text: 'Fan stopped' } }] } });
  await screen.rerender(<StartDiagnosis />);
  expect(mockGuard.mock.calls.at(-1)?.[0]).toBe(true);
  await fireEvent.changeText(screen.getByTestId('symptom'), mockJob.reported_fault);
  expect(mockGuard.mock.calls.at(-1)?.[0]).toBe(false);
});

it.each(['upload', 'diagnosis'])('keeps the issue editable during a refused %s and waits for the technician', async stage => {
  jest.useFakeTimers();
  try {
    const refused = stage === 'upload' ? mockUpload : mockStart;
    refused.mockRejectedValueOnce(new ApiError(429, { code: 'rate_limited' }, 90));
    await render(<StartDiagnosis />);
    const issue = screen.getByTestId('symptom');
    await fireEvent.changeText(issue, 'Rattling');
    await fireEvent.press(screen.getByLabelText('Add photo'));
    await fireEvent.press(screen.getByText('Take test photo'));
    const start = screen.getByTestId('start-session');
    await fireEvent.press(start);
    expect(screen.getByRole('button', { name: 'Try again in 2 min' })).toBeDisabled();
    expect(mockRefresh).not.toHaveBeenCalled();
    await fireEvent.press(start);
    expect(issue).toHaveDisplayValue('Rattling');
    await fireEvent.changeText(issue, 'Rattling when hot');
    jest.setSystemTime(Date.now() + 90_000);
    await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
    expect(start).toBeEnabled();
    expect(refused).toHaveBeenCalledTimes(1);
    await fireEvent.press(start);
    expect(refused).toHaveBeenCalledTimes(2);
    expect(mockUpload).toHaveBeenCalledTimes(stage === 'upload' ? 2 : 1);
    expect(mockStart).toHaveBeenLastCalledWith(mockApi, expect.objectContaining({
      symptom: 'Rattling when hot', photo_keys: ['clip-key'],
    }), expect.anything());
  } finally {
    jest.useRealTimers();
  }
});

async function attachFaultPhoto() {
  await fireEvent.press(screen.getByLabelText('Add photo'));
  await fireEvent.press(screen.getByText('Take test photo'));
}

it('can replace one photo after a partial upload without sending the retained photos twice', async () => {
  mockUpload.mockResolvedValueOnce('first').mockResolvedValueOnce('second')
    .mockRejectedValueOnce(new Error('no connection')).mockResolvedValueOnce('third').mockResolvedValueOnce('new');
  await render(<StartDiagnosis />);
  await attachFaultPhoto();
  await attachFaultPhoto();
  await attachFaultPhoto();
  const start = screen.getByTestId('start-session');
  await fireEvent.press(start);
  expect(mockStart).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'View fault photo 1 of 3' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'View fault photo 3 of 3' })).toBeEnabled();
  await fireEvent.press(screen.getByRole('button', { name: 'Remove photo 1 of 3' }));
  expect(screen.getByRole('button', { name: 'Remove photo 1 of 2' })).toBeEnabled();
  expect(screen.queryByLabelText('Remove photo 3 of 3')).toBeNull();
  await attachFaultPhoto();
  await fireEvent.press(start);
  expect(mockUpload).toHaveBeenCalledTimes(5);
  expect(mockStart.mock.calls[0][1].photo_keys).toEqual(['second', 'third', 'new']);
});

it.each(['expired', 'rejected'])('replaces an %s upload before submitting the same photo again', async reason => {
  jest.useFakeTimers();
  try {
    mockUpload.mockResolvedValueOnce('old').mockResolvedValueOnce('fresh');
    mockStart.mockRejectedValueOnce(reason === 'expired'
      ? new ApiError(429, { code: 'rate_limited' }, 4)
      : new ApiError(400, { code: 'validation' }));
    await render(<StartDiagnosis />);
    await attachFaultPhoto();
    const start = screen.getByTestId('start-session');
    await fireEvent.press(start);
    if (reason === 'expired') {
      jest.setSystemTime(Date.now() + 24 * 3600_000);
      await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
    }
    await fireEvent.press(start);
    expect(mockUpload).toHaveBeenCalledTimes(2);
    expect(mockStart.mock.calls[1][1].photo_keys).toEqual(['fresh']);
  } finally {
    jest.useRealTimers();
  }
});

it('can stop sending a photo without losing the issue or applying a late upload reply to the retry', async () => {
  let first!: (key: string) => void;
  let next!: (key: string) => void;
  mockUpload.mockReturnValueOnce(new Promise(resolve => { first = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { next = resolve; }));
  await render(<StartDiagnosis />);
  await fireEvent.changeText(screen.getByTestId('symptom'), 'Rattling in the afternoon');
  await fireEvent.press(screen.getByLabelText('Add photo'));
  await fireEvent.press(screen.getByText('Take test photo'));
  await fireEvent.press(screen.getByTestId('start-session'));
  const signal = mockUpload.mock.calls[0][2];
  expect(signal.aborted).toBe(false);
  await fireEvent.press(screen.getByText('Stop sending photos'));
  expect(signal.aborted).toBe(true);
  expect(screen.getByDisplayValue('Rattling in the afternoon')).toBeEnabled();
  expect(screen.getByLabelText('Remove photo')).toBeEnabled();
  await fireEvent.press(screen.getByTestId('start-session'));
  await act(async () => first('cancelled'));
  expect(mockStart).not.toHaveBeenCalled();
  expect(screen.getByText('Stop sending photos')).toBeEnabled();
  await act(async () => next('retry'));
  expect(mockStart).toHaveBeenCalledTimes(1);
  expect(mockStart.mock.calls[0][1]).toMatchObject({ symptom: 'Rattling in the afternoon', photo_keys: ['retry'] });
  expect(mockReplace).toHaveBeenCalledTimes(1);
});

it('keeps the full site beside the symptom when large text limits the navigation title', async () => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 568, scale: 1.375, fontScale: 1.5 });
  await render(<StartDiagnosis />);
  expect(screen.getByRole('header', { name: 'Harbor View Dental' })).toBeVisible();
  expect(screen.getByTestId('symptom')).toHaveDisplayValue('Warm air');
  await fireEvent.press(screen.getByRole('button', { name: 'Find first check' }));
  expect(mockStart).toHaveBeenCalledWith(mockApi, expect.objectContaining({ symptom: 'Warm air' }), expect.anything());
});

it('reviews a voice symptom and starts only after the technician confirms the combined text', async () => {
  await render(<StartDiagnosis />);
  await fireEvent.press(screen.getByTestId('talk'));
  expect(mockUpload).toHaveBeenCalledWith(mockApi, expect.objectContaining({
    kind: 'audio', contentType: 'audio/mp4', localUri: mockClip.uri, bytes: 2345,
  }), expect.anything());
  expect(mockTranscript).toHaveBeenCalledWith(mockApi, 'job', 'unit', 'clip-key', expect.anything());
  expect(mockStart).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByDisplayValue('A faint click'), 'Repeated clicks');
  await fireEvent.press(screen.getByText('Add to issue'));
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
  expect(mockStart).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('start-session'));
  expect(mockStart).toHaveBeenCalledWith(mockApi, expect.objectContaining({
    expected_asset_id: 'unit', symptom: 'Warm air\nRepeated clicks', source: 'voice', audio_key: 'clip-key',
  }), expect.anything());
  expect(mockReplace).toHaveBeenCalledTimes(1);
});

it.each(['ios', 'android'] as const)('returns to the written issue after speech fails without attaching audio on %s', async os => {
  mockTranscript.mockRejectedValueOnce(new ApiError(503, { code: 'degraded' }));
  const platform = jest.replaceProperty(Platform, 'OS', os);
  try {
    await render(<StartDiagnosis />);
    await fireEvent.changeText(screen.getByTestId('symptom'), 'Morning only');
    await fireEvent.press(screen.getByTestId('talk'));
    expect(screen.getByText('Try again')).toBeVisible();
    const action = screen.getByRole('button', { name: 'Discard recording and type' });
    await fireEvent.press(action);
    if (os === 'ios') await fireEvent(action, 'dismiss');
  } finally {
    platform.restore();
  }
  expect(screen.getByTestId('symptom')).toHaveDisplayValue('Morning only');
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
  await fireEvent.changeText(screen.getByTestId('symptom'), 'Morning only after rain');
  await fireEvent.press(screen.getByTestId('start-session'));
  expect(mockStart.mock.calls[0][1]).toMatchObject({ symptom: 'Morning only after rain', source: 'typed' });
  expect(mockStart.mock.calls[0][1]).not.toHaveProperty('audio_key');
});

it.each([false, true])('waits for Android window focus before opening the keyboard (left screen %s)', async left => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const remove = jest.fn();
  const events = jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove });
  const type = jest.fn();
  mockTranscript.mockRejectedValueOnce(new ApiError(503, { code: 'degraded' }));
  const view = await render(<VoiceIssue job="job" unit="unit" issue="Morning only" disabled={false} visitStarted={false}
    onReviewUnit={jest.fn()} onUse={jest.fn()} onType={type} onConflict={jest.fn()} />);
  await fireEvent.press(screen.getByTestId('talk'));
  await fireEvent.press(screen.getByRole('button', { name: 'Discard recording and type' }));
  await act(async () => { await new Promise<void>(done => requestAnimationFrame(() => done())); });
  expect(type).not.toHaveBeenCalled();
  const focus = events.mock.calls.find(([event]) => event === 'focus')?.[1];
  expect(focus).toBeDefined();
  if (left) await view.unmount();
  await act(async () => { focus?.('active'); });
  expect(remove).toHaveBeenCalled();
  expect(type).toHaveBeenCalledTimes(left ? 0 : 1);
});

it('retries a failed transcript without uploading twice and keeps the typed issue on discard', async () => {
  mockTranscript.mockRejectedValueOnce(new ApiError(503, { code: 'degraded' }));
  await render(<StartDiagnosis />);
  await fireEvent.press(screen.getByTestId('talk'));
  await fireEvent.press(screen.getByText('Try again'));
  expect(mockUpload).toHaveBeenCalledTimes(1);
  expect(mockTranscript).toHaveBeenCalledTimes(2);
  await fireEvent.press(screen.getByText('Discard recording'));
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
  await fireEvent.press(screen.getByTestId('start-session'));
  expect(mockStart.mock.calls[0][1]).toMatchObject({ symptom: 'Warm air', source: 'typed' });
  expect(mockStart.mock.calls[0][1]).not.toHaveProperty('audio_key');
});

it('aborts an unfinished upload and cannot use its reply after leaving the job', async () => {
  let uploaded!: (key: string) => void;
  mockUpload.mockReturnValueOnce(new Promise<string>(resolve => { uploaded = resolve; }));
  const view = await render(<StartDiagnosis />);
  await fireEvent.press(screen.getByTestId('talk'));
  await view.unmount();
  expect(mockUpload.mock.calls[0][2].aborted).toBe(true);
  await act(async () => uploaded('late'));
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
  expect(mockTranscript).not.toHaveBeenCalled();
  expect(mockStart).not.toHaveBeenCalled();
});

it('keeps the reviewed text when the technician removes the audio', async () => {
  await render(<StartDiagnosis />);
  await fireEvent.press(screen.getByTestId('talk'));
  await fireEvent.press(screen.getByText('Replace issue'));
  await fireEvent.press(screen.getByText('Recording attached'));
  await fireEvent.press(screen.getByTestId('start-session'));
  expect(mockStart.mock.calls[0][1]).toMatchObject({ symptom: 'A faint click', source: 'typed' });
  expect(mockStart.mock.calls[0][1]).not.toHaveProperty('audio_key');
});

it('leads back to the job if its equipment changed while recording', async () => {
  mockTranscript.mockRejectedValueOnce(new ApiError(409, { code: 'conflict' }));
  await render(<StartDiagnosis />);
  await fireEvent.press(screen.getByTestId('talk'));
  expect(screen.getByTestId('check-start-unit')).toBeTruthy();
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
  expect(mockStart).not.toHaveBeenCalled();
});

it('explains what happens to a recording before carrying just the confirmed words into the repair', async () => {
  await render(<StartDiagnosis />);
  await fireEvent.press(screen.getByTestId('talk'));
  await fireEvent.press(screen.getByText('Replace issue'));
  await fireEvent.press(screen.getByText('Close without diagnosis'));
  expect(screen.getByText('Continue without attachments?')).toBeVisible();
  expect(mockPush).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Back to the issue'));
  expect(screen.getByText('Recording attached')).toBeVisible();
  await fireEvent.press(screen.getByText('Close without diagnosis'));
  mockCarry.mockRejectedValueOnce(new Error('storage full'));
  await fireEvent.press(screen.getByText('Continue to report'));
  expect(screen.getByText('Could not save the symptom')).toBeVisible();
  expect(mockPush).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Try again'));
  expect(mockCarry.mock.calls[1].slice(1)).toEqual(['tech', mockJob, 'unit', null, 'A faint click', undefined]);
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/job/[id]/close', params: { id: 'job' } });
  expect(mockStart).not.toHaveBeenCalled();
});

it('warns about unverified checks before starting without blocking the technician', async () => {
  mockJob.asset.has_manuals = false;
  await render(<StartDiagnosis />);
  expect(screen.getByText(/checks are unverified/i)).toBeVisible();
  expect(screen.getByText(/Ask your lead to add/)).toBeVisible();
  expect(screen.queryByText('Upload manual on web')).toBeNull();
  await fireEvent.press(screen.getByTestId('start-session'));
  expect(mockStart).toHaveBeenCalledTimes(1);
});

it('keeps corrected speech open when another device starts this job during review', async () => {
  await render(<StartDiagnosis />);
  await fireEvent.changeText(screen.getByTestId('symptom'), 'Warm lobby');
  await fireEvent.press(screen.getByTestId('talk'));
  await fireEvent.changeText(screen.getByDisplayValue('A faint click'), 'Clicks after lunch');
  mockLiveJob.mockReturnValue({ view: { job: { ...mockJob, status: 'in_progress', session: otherVisit } }, rows: [] });
  await screen.rerender(<StartDiagnosis />);
  expect(screen.getByDisplayValue('Clicks after lunch')).toBeVisible();
  expect(screen.getByText('Only the reviewed words can be added. The recording won’t be attached.')).toBeVisible();
  expect(mockRemove).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Add to issue'));
  expect(screen.getByText('Warm lobby\nClicks after lunch')).toBeVisible();
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
  expect(mockSubmit).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Add to visit log'));
  const [observation] = mockSubmit.mock.calls[0];
  expect(observation.body).toMatchObject({ kind: 'note', payload: { text: 'Warm lobby\nClicks after lunch' } });
  expect(JSON.stringify(observation)).not.toContain('clip-key');
  expect(mockStart).not.toHaveBeenCalled();
});

it('retains the pending transcript on the same unit until the technician discards it', async () => {
  let respond!: () => void;
  mockTranscript.mockImplementationOnce(() => new Promise(resolve => {
    respond = () => resolve({ text: 'Intermittent noise', confidence: 0.95 });
  }));
  await render(<StartDiagnosis />);
  await fireEvent.changeText(screen.getByTestId('symptom'), 'Room too warm');
  await fireEvent.press(screen.getByTestId('talk'));
  mockLiveJob.mockReturnValue({ view: { job: { ...mockJob, session: otherVisit } }, rows: [] });
  await screen.rerender(<StartDiagnosis />);
  await act(async () => respond());
  expect(screen.getByDisplayValue('Intermittent noise')).toBeVisible();
  await fireEvent.press(screen.getByText('Discard recording'));
  expect(screen.getByText('Room too warm')).toBeVisible();
  expect(screen.queryByText('Intermittent noise')).toBeNull();
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
});

it('recovers the typed issue if the server refused speech because this visit already started', async () => {
  mockTranscript.mockRejectedValueOnce(new ApiError(409, { code: 'conflict' }));
  await render(<StartDiagnosis />);
  await fireEvent.changeText(screen.getByTestId('symptom'), 'Motor is noisy');
  await fireEvent.press(screen.getByTestId('talk'));
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  mockLiveJob.mockReturnValue({ view: { job: { ...mockJob, status: 'in_progress', session: otherVisit } }, rows: [] });
  await screen.rerender(<StartDiagnosis />);
  expect(screen.getByText('Motor is noisy')).toBeVisible();
  expect(screen.getByText('The recording could not be transcribed and wasn’t added to this visit.')).toBeVisible();
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
  await fireEvent.press(screen.getByText('Add to visit log'));
  expect(mockSubmit.mock.calls[0][0].body).toMatchObject({ kind: 'note', payload: { text: 'Motor is noisy' } });
  expect(mockStart).not.toHaveBeenCalled();
});

it('ends transcript review when the job is no longer available', async () => {
  await render(<StartDiagnosis />);
  await fireEvent.press(screen.getByTestId('talk'));
  expect(screen.getByDisplayValue('A faint click')).toBeVisible();
  mockLiveJob.mockReturnValue({ blocked: null });
  await screen.rerender(<StartDiagnosis />);
  expect(screen.queryByDisplayValue('A faint click')).toBeNull();
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockStart).not.toHaveBeenCalled();
});

it.each(['one', 'both'])('holds the open photo when a refresh confirms %s of the attachments', async confirmed => {
  mockStart.mockResolvedValueOnce({ session: otherVisit });
  mockUpload.mockResolvedValueOnce('first').mockResolvedValueOnce('second');
  await render(<StartDiagnosis />);
  await attachFaultPhoto();
  await attachFaultPhoto();
  await fireEvent.press(screen.getByTestId('start-session'));
  await fireEvent.press(screen.getByRole('button', { name: 'View fault photo 1 of 2' }));
  const image = screen.getByTestId('preview').props.source;
  await fireEvent.press(screen.getByLabelText('Next photo'));
  const second = screen.getByTestId('preview').props.source;
  expect(second).not.toEqual(image);
  mockVisit.mockReturnValue({ data: { ...otherVisit, events: [
    { kind: 'symptom', payload: { text: 'Fan stopped', photo_keys: confirmed === 'one' ? ['first'] : ['first', 'second'] } },
  ] } });
  await screen.rerender(<StartDiagnosis />);
  expect(screen.getByTestId('preview')).toHaveProp('source', second);
  expect(screen.getByLabelText('Fault photo 2 of 2')).toBeVisible();
  await fireEvent.press(screen.getByText('Close photo'));
  if (confirmed === 'one') expect(screen.getByRole('button', { name: 'View fault photo' })).toBeEnabled();
  else expect(screen.queryByRole('button', { name: /View fault photo/ })).toBeNull();
  expect(screen.queryByText('Remove')).toBeNull();
  await fireEvent.press(screen.getByText('Add to visit log'));
  const { body } = mockSubmit.mock.calls[0][0];
  if (confirmed === 'one') expect(body.payload.key).toBe('second');
  else expect(body).toMatchObject({ kind: 'note', payload: { text: 'Warm air' } });
  expect(mockUpload).toHaveBeenCalledTimes(2);
});
