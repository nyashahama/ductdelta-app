import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { Dimensions } from 'react-native';

import { ApiError } from '@/api/errors';
import StartDiagnosis from '@/app/job/[id]/start';

const mockStart = jest.fn();
const mockPush = jest.fn();
const mockCarry = jest.fn();
const mockTranscript = jest.fn();
const mockUpload = jest.fn();
const mockRemove = jest.fn();
const mockReplace = jest.fn();
const mockApi = {};
const mockClip = { uri: 'file:///issue.m4a', durationMs: 2000 };
const mockJob = { id: 'job', asset_id: 'unit', reported_fault: 'Warm air', asset: { id: 'unit', site_name: 'Harbor View Dental', has_manuals: true, model_text: '48TC', manufacturer_text: 'Aurora' } };

jest.mock('expo-router', () => ({
  Stack: { Screen: () => null }, useLocalSearchParams: () => ({ id: 'job' }),
  router: { push: (path: unknown) => mockPush(path), replace: (path: string) => mockReplace(path) },
}));
jest.mock('expo-file-system', () => ({ File: class { size = 2345; } }));
jest.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ setQueryData: jest.fn(), invalidateQueries: jest.fn(), removeQueries: jest.fn() }) }));
jest.mock('@/auth/session', () => ({ useApi: () => mockApi, useSignedIn: () => ({ user: { id: 'tech', role: 'tech' } }) }));
jest.mock('@/features/fix/repairDraftStore', () => ({ carrySymptom: (...args: unknown[]) => mockCarry(...args) }));
jest.mock('@/api/ids', () => ({ uuidv7: () => 'session' }));
jest.mock('@/config', () => ({ voiceSupported: true }));
jest.mock('@/api/endpoints', () => ({
  startSession: (...args: unknown[]) => mockStart(...args),
  transcribeSymptom: (...args: unknown[]) => mockTranscript(...args),
}));
jest.mock('@/features/jobs/useJobScreen', () => ({ useJobScreen: () => ({ view: { job: mockJob } }) }));
jest.mock('@/features/capture/FramedCamera', () => ({ FramedCamera: () => null }));
jest.mock('@/features/capture/useTemporaryPhotos', () => ({ useTemporaryPhotos: jest.fn() }));
jest.mock('@/features/capture/photo', () => ({ uploadNow: (...args: unknown[]) => mockUpload(...args) }));
jest.mock('@/features/session/TalkButton', () => {
  const { Button } = jest.requireActual('react-native');
  return { TalkButton: ({ onRecorded }: { onRecorded: (clip: typeof mockClip) => void }) =>
    <Button testID="talk" title="Describe by voice" onPress={() => onRecorded(mockClip)} /> };
});
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ cache: { put: jest.fn(async () => undefined) } }) }));
jest.mock('@/offline/files', () => ({ deleteFiles: (uris: string[]) => mockRemove(uris) }));
jest.mock('@/offline/network', () => ({ useOnline: () => true }));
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
  mockJob.asset.has_manuals = true;
  mockUpload.mockResolvedValue('clip-key');
  mockCarry.mockResolvedValue({ kind: 'ready' });
  mockTranscript.mockResolvedValue({ text: 'A faint click', confidence: 0.97 });
  mockStart.mockResolvedValue({ session: { id: 'started' } });
});

afterEach(() => jest.restoreAllMocks());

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
  expect(mockCarry.mock.calls[1].slice(1)).toEqual(['tech', 'job', 'unit', null, 'A faint click', undefined]);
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
