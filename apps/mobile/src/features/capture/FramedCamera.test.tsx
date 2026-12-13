import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { deleteFiles } from '@/offline/files';

import { FramedCamera } from './FramedCamera';
import { pickPhoto, type CapturedPhoto } from './photo';

jest.mock('expo-router', () => ({ useIsFocused: () => true }));
const mockPermission = jest.fn(() => ({ granted: false, canAskAgain: true }));
jest.mock('expo-camera', () => {
  const { View } = jest.requireActual('react-native');
  return {
    useCameraPermissions: () => [mockPermission()],
    CameraView: (props: object) => <View {...props} testID="preview" />,
  };
});
jest.mock('@/offline/appState', () => ({ useAppActive: () => true }));
jest.mock('@/offline/files', () => ({ deleteFiles: jest.fn() }));
jest.mock('./photo', () => ({ pickPhoto: jest.fn() }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/haptics', () => ({ haptics: { tap: jest.fn(), press: jest.fn(), error: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => ({
  View: jest.requireActual('react-native').View, createAnimatedComponent: (component: unknown) => component,
  useSharedValue: () => ({ set: jest.fn() }), useReducedMotion: () => true, useAnimatedStyle: () => ({}),
}));

beforeEach(() => { mockPermission.mockReturnValue({ granted: false, canAskAgain: true }); });

it('explains a slow camera, keeps alternatives available and retries a failed start', async () => {
  mockPermission.mockReturnValue({ granted: true, canAskAgain: true });
  await render(<FramedCamera title="Scan" layout="nameplate" hint="Fit the label"
    onManual={jest.fn()} onCaptured={jest.fn()} onClose={jest.fn()} />);
  expect(screen.getByTestId('shutter')).toBeDisabled();
  expect(screen.getByText('Opening camera…')).toBeVisible();
  expect(screen.getByLabelText('Photos')).toBeEnabled();
  expect(screen.getByTestId('manual-entry')).toBeEnabled();
  await fireEvent(screen.getByTestId('preview'), 'mountError');
  expect(screen.queryByText('Opening camera…')).toBeNull();
  expect(screen.getByTestId('shutter')).toBeDisabled();
  const before = screen.getByTestId('preview');
  await fireEvent.press(screen.getByText('Try camera again'));
  expect(screen.getByTestId('preview')).not.toBe(before);
  await fireEvent(screen.getByTestId('preview'), 'cameraReady');
  expect(screen.queryByText('Opening camera…')).toBeNull();
  expect(screen.getByTestId('shutter')).toBeEnabled();
  expect(screen.getByText('Fit the label')).toBeVisible();
});

it('lets the technician retry a silent camera without enabling an older preview', async () => {
  jest.useFakeTimers();
  try {
    mockPermission.mockReturnValue({ granted: true, canAskAgain: true });
    const captured = jest.fn();
    await render(<FramedCamera title="Fault photo" hint="Show the display" onCaptured={captured} onClose={jest.fn()} />);
    const first = screen.getByTestId('preview');
    const lateReady = first.props.onCameraReady;
    const lateError = first.props.onMountError;
    const advance = async (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    await advance(7999);
    expect(screen.getByText('Opening camera…')).toBeVisible();
    await advance(1);
    expect(screen.getByTestId('shutter')).toBeDisabled();
    expect(screen.getByLabelText('Photos')).toBeEnabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Try camera again' }));
    expect(screen.getByTestId('preview')).not.toBe(first);
    await act(async () => { lateReady(); });
    expect(screen.getByText('Opening camera…')).toBeVisible();
    expect(screen.getByTestId('shutter')).toBeDisabled();
    await fireEvent(screen.getByTestId('preview'), 'cameraReady');
    await act(async () => { lateError(); });
    await advance(9000);
    expect(screen.getByTestId('shutter')).toBeEnabled();
    expect(screen.queryByText('Try camera again')).toBeNull();
    expect(captured).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

it('accepts a late first frame if the technician has not restarted the camera', async () => {
  jest.useFakeTimers();
  try {
    mockPermission.mockReturnValue({ granted: true, canAskAgain: true });
    await render(<FramedCamera title="Scan" layout="nameplate" hint="Fit the label"
      onManual={jest.fn()} onCaptured={jest.fn()} onClose={jest.fn()} />);
    await act(async () => { await jest.advanceTimersByTimeAsync(8500); });
    expect(screen.getByTestId('manual-entry')).toBeEnabled();
    expect(screen.getByText('Try camera again')).toBeVisible();
    await fireEvent(screen.getByTestId('preview'), 'cameraReady');
    expect(screen.getByTestId('shutter')).toBeEnabled();
    expect(screen.queryByText('Try camera again')).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

it('offers another photo or a written note when a selected photo cannot be read', async () => {
  const manual = jest.fn();
  const confirm = jest.fn();
  jest.mocked(pickPhoto).mockRejectedValueOnce(new Error('Cannot decode'));
  await render(<FramedCamera title="Visit photo" hint="Photograph what you see" manualLabel="Write note"
    onManual={manual} onCaptured={confirm} onClose={jest.fn()} />);
  await fireEvent.press(screen.getByLabelText('Choose a photo'));
  expect(screen.getByText('Couldn’t open this photo. Try another photo.')).toBeVisible();
  expect(screen.getByLabelText('Choose a photo')).toBeEnabled();
  await fireEvent.press(screen.getByText('Write note'));
  expect(manual).toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
});

it('releases the lens while the gallery is open and restarts it when the picker is cancelled', async () => {
  mockPermission.mockReturnValue({ granted: true, canAskAgain: true });
  let cancel!: () => void;
  jest.mocked(pickPhoto).mockImplementationOnce(() => new Promise(resolve => { cancel = () => resolve(null); }));
  await render(<FramedCamera title="Scan" layout="nameplate" hint="Fit the label"
    onManual={jest.fn()} onCaptured={jest.fn()} onClose={jest.fn()} />);
  await fireEvent(screen.getByTestId('preview'), 'cameraReady');
  await fireEvent.press(screen.getByLabelText('Photos'));
  expect(screen.queryByTestId('preview')).toBeNull();
  expect(screen.getByTestId('shutter')).toBeDisabled();
  await act(async () => cancel());
  expect(screen.getByTestId('preview')).toBeTruthy();
  expect(screen.getByTestId('shutter')).toBeDisabled();
  await fireEvent(screen.getByTestId('preview'), 'cameraReady');
  expect(screen.getByTestId('shutter')).toBeEnabled();
});

it('releases the prepared copy if a photo finishes after the technician chose manual entry', async () => {
  let complete!: (photo: CapturedPhoto) => void;
  jest.mocked(pickPhoto).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const accept = jest.fn();
  const manual = jest.fn();
  await render(<FramedCamera title="Scan" layout="nameplate" hint="Fit the label"
    onManual={manual} onCaptured={accept} onClose={jest.fn()} />);
  await fireEvent.press(screen.getByText('Choose a photo'));
  await fireEvent.press(screen.getByTestId('manual-entry'));
  expect(manual).toHaveBeenCalled();
  await act(async () => complete({ localUri: 'file:///pending/one.jpg', previewUri: 'file:///pending/one.jpg',
    localRef: 'local://one', kind: 'photo', contentType: 'image/jpeg', bytes: 3000 }));
  expect(accept).not.toHaveBeenCalled();
  expect(deleteFiles).toHaveBeenCalledWith(['file:///pending/one.jpg']);
});
