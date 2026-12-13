import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AppState, Linking } from 'react-native';

import { TalkButton } from './TalkButton';

const mockClip = { uri: 'file:///clip.m4a', durationMs: 1400 };
const mockRecord = jest.fn();
const mockStop = jest.fn(async () => undefined);
const mockCheck = jest.fn();
const mockPermission = jest.fn();
const mockMode = jest.fn();
const mockToast = jest.fn();
const mockSend = jest.fn();
const mockRemove = jest.fn();
const mockRecorder = {
  uri: mockClip.uri, prepareToRecordAsync: jest.fn(), record: mockRecord, stop: mockStop,
  getStatus: jest.fn(() => ({ durationMillis: mockClip.durationMs, isRecording: true })),
};
let mockEvent: ((event: { isFinished: boolean; hasError: boolean }) => void) | undefined;
jest.mock('expo-audio', () => ({
  RecordingPresets: { HIGH_QUALITY: {} },
  getRecordingPermissionsAsync: () => mockCheck(),
  requestRecordingPermissionsAsync: () => mockPermission(),
  setAudioModeAsync: (mode: unknown) => mockMode(mode),
  useAudioRecorder: (_: unknown, onEvent: typeof mockEvent) => { mockEvent = onEvent; return mockRecorder; },
  useAudioRecorderState: () => ({ durationMillis: mockClip.durationMs }),
}));
jest.mock('expo-router', () => ({ useFocusEffect: (fn: () => void) => jest.requireActual('react').useEffect(fn, [fn]) }));
jest.mock('@/offline/files', () => ({ deleteFiles: (uris: string[]) => mockRemove(uris) }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/Feedback', () => ({ useToast: () => mockToast }));
jest.mock('@/ui/haptics', () => ({ haptics: { press: jest.fn(), tap: jest.fn(), success: jest.fn(), firm: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => {
  const View = jest.requireActual('react-native').View;
  const transition = { duration: () => transition, reduceMotion: () => transition, springify: () => transition,
    damping: () => transition, stiffness: () => transition };
  return { createAnimatedComponent: (component: unknown) => component, View, FadeInDown: transition,
    FadeOutDown: transition, SlideInDown: transition, ReduceMotion: { System: 'system' },
    useSharedValue: () => ({ set: jest.fn() }), useReducedMotion: () => true, useAnimatedStyle: () => ({}) };
});

beforeEach(() => {
  mockCheck.mockResolvedValue({ granted: true, canAskAgain: true });
  mockPermission.mockResolvedValue({ granted: true, canAskAgain: true });
  mockMode.mockResolvedValue(undefined);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); jest.clearAllMocks(); });

async function tapVoice() {
  const button = screen.getByTestId('talk');
  await fireEvent.press(button);
}

const lifted = { nativeEvent: { touches: [] } };
const moving = { nativeEvent: { touches: [{}] } };

it.each([
  ['note', 'Record a voice note', 'Recording voice note', 'Save voice note'],
  ['answer', 'Answer by voice', 'Recording voice answer', 'Send recording'],
  ['issue', 'Describe by voice', 'Recording the issue', 'Transcribe recording'],
] as const)('identifies %s before and during hands-free capture', async (purpose, label, title, action) => {
  await render(<TalkButton purpose={purpose} onRecorded={mockSend} />);
  const trigger = screen.getByRole('button', { name: label });
  expect(trigger).toBeEnabled();
  expect(trigger).toHaveProp('accessibilityHint', expect.stringContaining(
    purpose === 'note' ? 'release to save' : purpose === 'issue' ? 'release to transcribe' : 'release to send',
  ));
  await tapVoice();
  expect(screen.getByText(title)).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: action }));
  expect(mockSend).toHaveBeenCalledTimes(1);
});

it.each([
  ['note', 'Save', 'Release to save'],
  ['issue', 'Transcribe', 'Release to transcribe'],
  ['answer', 'Send', 'Release to send'],
] as const)('shows what happens on release when holding a voice %s', async (purpose, action, hint) => {
  await render(<TalkButton purpose={purpose} onRecorded={mockSend} />);
  const trigger = screen.getByTestId('talk');
  await fireEvent(trigger, 'longPress');
  expect(screen.getByText(hint)).toBeVisible();
  expect(screen.getByText(action)).toBeVisible();
  expect(mockSend).not.toHaveBeenCalled();
  await fireEvent(trigger, 'pressOut', lifted);
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockSend).toHaveBeenCalledWith(mockClip);
});

it('does not ask for permission or record when a scroll begins on Voice', async () => {
  await render(<TalkButton onRecorded={mockSend} />);
  const button = screen.getByTestId('talk');
  await fireEvent(button, 'pressIn');
  await fireEvent(button, 'pressOut', moving);
  expect(mockCheck).not.toHaveBeenCalled();
  expect(mockRecord).not.toHaveBeenCalled();
  await tapVoice();
  expect(screen.getByText('Send recording')).toBeTruthy();
});

it('discards a held clip when the finger drags away instead of releasing', async () => {
  await render(<TalkButton onRecorded={mockSend} />);
  const button = screen.getByTestId('talk');
  await fireEvent(button, 'longPress');
  expect(mockRecord).toHaveBeenCalledTimes(1);
  await fireEvent(button, 'pressOut', moving);
  expect(mockStop).toHaveBeenCalledTimes(1);
  expect(mockSend).not.toHaveBeenCalled();
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
  expect(screen.queryByText('Send recording')).toBeNull();
});

it('cancels an unfinished start on release instead of recording after the finger lifts', async () => {
  let resume!: () => void;
  mockRecorder.prepareToRecordAsync.mockReturnValueOnce(new Promise<void>(resolve => { resume = resolve; }));
  await render(<TalkButton onRecorded={mockSend} />);
  const button = screen.getByTestId('talk');
  await fireEvent(button, 'longPress');
  await fireEvent(button, 'pressOut', lifted);
  await act(async () => resume());
  expect(mockRecord).not.toHaveBeenCalled();
  expect(mockStop).toHaveBeenCalledTimes(1);
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
  expect(mockSend).not.toHaveBeenCalled();
});

it('cancels a hands-free start while access is being checked and ignores stale grants', async () => {
  let allow!: () => void;
  mockCheck.mockReturnValueOnce(new Promise(resolve => { allow = () => resolve({ granted: true }); }));
  await render(<TalkButton purpose="issue" label="Describe by voice" onRecorded={mockSend} />);
  await tapVoice();
  expect(screen.getByRole('button', { name: 'Cancel voice recording' })).toBeEnabled();
  await tapVoice();
  expect(screen.getByText('Describe by voice')).toBeVisible();
  expect(mockRecord).not.toHaveBeenCalled();

  // A second take can start even if the permission service lost the first reply.
  await tapVoice();
  expect(screen.getByText('Transcribe recording')).toBeVisible();
  await act(async () => allow());
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(mockStop).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Discard recording'));
  expect(mockSend).not.toHaveBeenCalled();
});

it('does not start the microphone after cancelling a pending permission prompt', async () => {
  let allow!: () => void;
  mockCheck.mockResolvedValueOnce({ granted: false, canAskAgain: true });
  mockPermission.mockReturnValueOnce(new Promise(resolve => { allow = () => resolve({ granted: true }); }));
  await render(<TalkButton onRecorded={mockSend} />);
  await tapVoice();
  await tapVoice();
  await act(async () => allow());
  expect(mockMode).not.toHaveBeenCalled();
  expect(mockRecord).not.toHaveBeenCalled();
  expect(screen.getByText('Hold to talk')).toBeVisible();
});

it('releases a cancelled microphone before letting a second take use the recorder', async () => {
  let prepared!: () => void;
  mockRecorder.prepareToRecordAsync.mockReturnValueOnce(new Promise<void>(resolve => { prepared = resolve; }));
  await render(<TalkButton onRecorded={mockSend} />);
  await tapVoice();
  await tapVoice();
  expect(screen.getByTestId('talk')).toBeDisabled();
  await tapVoice();
  expect(mockRecorder.prepareToRecordAsync).toHaveBeenCalledTimes(1);
  await act(async () => prepared());
  expect(mockStop).toHaveBeenCalledTimes(1);
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
  expect(mockRecord).not.toHaveBeenCalled();
  await tapVoice();
  expect(mockRecord).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByText('Discard recording'));
  expect(mockSend).not.toHaveBeenCalled();
});

it('gives a hands-free recording an explicit send and discard choice', async () => {
  await render(<TalkButton onRecorded={mockSend} />);
  await tapVoice();
  expect(mockRecord).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByText('Discard recording'));
  expect(mockStop).toHaveBeenCalledTimes(1);
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
  expect(mockSend).not.toHaveBeenCalled();
  await tapVoice();
  await fireEvent.press(screen.getByText('Send recording'));
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockSend).toHaveBeenCalledWith(mockClip);
  expect(mockMode).toHaveBeenLastCalledWith({ allowsRecording: false });
});

it('sends a held answer once on release and recovers from a failed stop', async () => {
  await render(<TalkButton onRecorded={mockSend} />);
  const button = screen.getByTestId('talk');
  mockStop.mockRejectedValueOnce(new Error('interruption'));
  await fireEvent(button, 'longPress');
  await fireEvent(button, 'pressOut', lifted);
  expect(mockSend).not.toHaveBeenCalled();
  expect(mockMode).toHaveBeenLastCalledWith({ allowsRecording: false });
  await fireEvent(button, 'longPress');
  await fireEvent(button, 'pressOut', lifted);
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockSend).toHaveBeenCalledWith(mockClip);
});

it('uses an existing grant without reopening the system permission activity', async () => {
  await render(<TalkButton onRecorded={mockSend} />);
  await tapVoice();
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(mockPermission).not.toHaveBeenCalled();
});

it('waits for the permission activity to return, then requires an explicit send', async () => {
  const subscriptions = jest.spyOn(AppState, 'addEventListener');
  mockCheck.mockResolvedValueOnce({ granted: false, canAskAgain: true });
  let allow!: () => void;
  mockPermission.mockReturnValueOnce(new Promise(resolve => { allow = () => resolve({ granted: true }); }));
  await render(<TalkButton onRecorded={mockSend} />);
  await tapVoice();
  const change = subscriptions.mock.calls.find(([name]) => name === 'change')?.[1];
  await act(async () => { change?.('background'); });
  expect(mockRecord).not.toHaveBeenCalled();
  await act(async () => { change?.('active'); allow(); });
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Send recording')).toBeTruthy();
  expect(mockSend).not.toHaveBeenCalled();
});

it('does not open the microphone if permission resolves in the background', async () => {
  const subscriptions = jest.spyOn(AppState, 'addEventListener');
  mockCheck.mockResolvedValueOnce({ granted: false, canAskAgain: true });
  let allow!: () => void;
  mockPermission.mockReturnValueOnce(new Promise(resolve => { allow = () => resolve({ granted: true }); }));
  await render(<TalkButton onRecorded={mockSend} />);
  await tapVoice();
  const change = subscriptions.mock.calls.find(([name]) => name === 'change')?.[1];
  await act(async () => { change?.('background'); allow(); });
  await act(async () => { change?.('active'); });
  expect(mockRecord).not.toHaveBeenCalled();
  await tapVoice();
  expect(mockRecord).toHaveBeenCalledTimes(1);
});

it('never starts a recording when permission resolves after leaving', async () => {
  let allow!: () => void;
  mockCheck.mockResolvedValueOnce({ granted: false, canAskAgain: true });
  mockPermission.mockReturnValueOnce(new Promise(resolve => { allow = () => resolve({ granted: true }); }));
  const view = await render(<TalkButton onRecorded={mockSend} />);
  await tapVoice();
  await view.unmount();
  await act(async () => allow());
  expect(mockRecord).not.toHaveBeenCalled();
  expect(mockSend).not.toHaveBeenCalled();
});

it('stops the microphone on background and does not submit interrupted audio', async () => {
  const subscriptions = jest.spyOn(AppState, 'addEventListener');
  await render(<TalkButton onRecorded={mockSend} />);
  await tapVoice();
  const change = subscriptions.mock.calls.find(([name]) => name === 'change')?.[1];
  await act(async () => { change?.('background'); });
  expect(mockStop).toHaveBeenCalledTimes(1);
  expect(mockMode).toHaveBeenLastCalledWith({ allowsRecording: false });
  expect(mockSend).not.toHaveBeenCalled();
  expect(screen.queryByText('Send recording')).toBeNull();
});

it('offers the system settings for a blocked microphone and works after permission changes', async () => {
  const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  mockCheck.mockResolvedValueOnce({ granted: false, canAskAgain: false });
  await render(<TalkButton onRecorded={mockSend} />);
  await tapVoice();
  expect(mockRecord).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Open settings'));
  expect(open).toHaveBeenCalled();
  await tapVoice();
  expect(mockRecord).toHaveBeenCalledTimes(1);
  await act(async () => mockEvent?.({ hasError: true, isFinished: true }));
  expect(screen.queryByText('Send recording')).toBeNull();
  expect(mockMode).toHaveBeenLastCalledWith({ allowsRecording: false });
  expect(mockSend).not.toHaveBeenCalled();
});

it('never submits a clip when the old step leaves while stop is pending', async () => {
  let resolve!: () => void;
  mockStop.mockImplementationOnce(() => new Promise<undefined>(done => { resolve = () => done(undefined); }));
  const view = await render(<TalkButton onRecorded={mockSend} />);
  await tapVoice();
  await fireEvent.press(screen.getByText('Send recording'));
  await view.unmount();
  await act(async () => resolve());
  expect(mockSend).not.toHaveBeenCalled();
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
});

it('stops even when the OS can no longer report the duration', async () => {
  mockRecorder.getStatus.mockImplementationOnce(() => { throw new Error('audio session lost'); });
  await render(<TalkButton onRecorded={mockSend} />);
  await tapVoice();
  await fireEvent.press(screen.getByText('Send recording'));
  expect(mockStop).toHaveBeenCalledTimes(1);
  expect(mockSend).not.toHaveBeenCalled();
  expect(mockMode).toHaveBeenLastCalledWith({ allowsRecording: false });
});

it('holds a full clip for approval and discards clips too short for speech', async () => {
  jest.useFakeTimers();
  await render(<TalkButton onRecorded={mockSend} />);
  await tapVoice();
  await act(async () => { await jest.advanceTimersByTimeAsync(119_000); });
  expect(screen.getByText('Recording limit reached')).toBeTruthy();
  expect(mockStop).toHaveBeenCalledTimes(1);
  expect(mockSend).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Send recording'));
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockStop).toHaveBeenCalledTimes(1);
  mockRecorder.getStatus.mockReturnValueOnce({ durationMillis: 250, isRecording: true });
  await tapVoice();
  await fireEvent.press(screen.getByText('Send recording'));
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockRemove).toHaveBeenCalledWith([mockClip.uri]);
});
