import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Linking } from 'react-native';

import { deleteFiles } from '@/offline/files';

import { FramedCamera } from './FramedCamera';
import { pickPhoto, preparePhoto, type CapturedPhoto } from './photo';

jest.mock('expo-router', () => ({ useIsFocused: () => true }));
type Access = { granted: boolean; canAskAgain: boolean };
const mockPermission = jest.fn<Promise<Access>, []>();
const mockRequest = jest.fn<Promise<Access>, []>();
type Shot = { uri: string; width: number; height: number };
const mockTake = jest.fn<Promise<Shot>, []>();
jest.mock('expo-camera', () => {
  const { useImperativeHandle } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    useCameraPermissions: () => [null, mockRequest, mockPermission],
    CameraView: function Camera({ ref, ...props }: { ref: unknown }) {
      useImperativeHandle(ref, () => ({ takePictureAsync: mockTake }), []);
      return <View {...props} testID="preview" />;
    },
  };
});
const mockActive = jest.fn(() => true);
jest.mock('@/offline/appState', () => ({ useAppActive: () => mockActive() }));
jest.mock('@/offline/files', () => ({ deleteFiles: jest.fn() }));
jest.mock('./photo', () => ({ pickPhoto: jest.fn(), preparePhoto: jest.fn() }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/haptics', () => ({ haptics: { tap: jest.fn(), press: jest.fn(), firm: jest.fn(), error: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => ({
  withTiming: jest.fn(), withSequence: jest.fn(),
  View: jest.requireActual('react-native').View, createAnimatedComponent: (component: unknown) => component,
  useSharedValue: () => ({ set: jest.fn() }), useReducedMotion: () => true, useAnimatedStyle: () => ({}),
}));

beforeEach(() => {
  mockPermission.mockReset().mockResolvedValue({ granted: false, canAskAgain: true });
  mockRequest.mockReset();
  mockTake.mockReset();
  jest.mocked(preparePhoto).mockReset();
  jest.mocked(deleteFiles).mockClear();
  mockActive.mockReturnValue(true);
});

it('keeps the library and manual entry available when the camera check fails', async () => {
  mockPermission.mockRejectedValueOnce(new Error('Permission service unavailable'));
  const manual = jest.fn();
  await render(<FramedCamera title="Scan" layout="nameplate" hint="Fit the label"
    onManual={manual} onCaptured={jest.fn()} onClose={jest.fn()} />);
  expect(screen.getByText('Couldn’t check camera access')).toBeVisible();
  expect(screen.getByText('Choose a photo')).toBeEnabled();
  expect(screen.getByText('Allow camera')).toBeEnabled();
  expect(screen.queryByText('Open Settings')).toBeNull();
  await fireEvent.press(screen.getByTestId('manual-entry'));
  expect(manual).toHaveBeenCalled();
  expect(mockRequest).not.toHaveBeenCalled();
});

it('offers an alternative after a stalled check and ignores the old result after an explicit grant', async () => {
  jest.useFakeTimers();
  try {
    let finish!: (access: Access) => void;
    mockPermission.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    mockRequest.mockResolvedValueOnce({ granted: true, canAskAgain: true });
    await render(<FramedCamera title="Issue photo" hint="Photograph the issue" manualLabel="Write note"
      onManual={jest.fn()} onCaptured={jest.fn()} onClose={jest.fn()} />);
    expect(screen.getByText('Checking camera access…')).toBeVisible();
    await act(async () => { await jest.advanceTimersByTimeAsync(1500); });
    expect(screen.getByLabelText('Choose a photo')).toBeEnabled();
    expect(screen.getByLabelText('Write note')).toBeEnabled();
    expect(mockRequest).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('allow-camera'));
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('preview')).toBeVisible();
    await act(async () => finish({ granted: false, canAskAgain: false }));
    expect(screen.getByTestId('preview')).toBeVisible();
  } finally {
    jest.useRealTimers();
  }
});

it('shows a pending permission request and still lets the technician type', async () => {
  let finish!: (access: Access) => void;
  mockRequest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render(<FramedCamera title="Scan" layout="nameplate" hint="Fit the label"
    onManual={jest.fn()} onCaptured={jest.fn()} onClose={jest.fn()} />);
  await fireEvent.press(screen.getByTestId('allow-camera'));
  expect(screen.getByTestId('allow-camera')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Allow camera', busy: true })).toBeVisible();
  expect(screen.getByTestId('manual-entry')).toBeEnabled();
  expect(mockRequest).toHaveBeenCalledTimes(1);
  await act(async () => finish({ granted: false, canAskAgain: false }));
  expect(screen.getByText('Open Settings')).toBeEnabled();
});

it('rechecks a permanent denial after a visit to system settings', async () => {
  const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  try {
    mockPermission.mockResolvedValueOnce({ granted: false, canAskAgain: false })
      .mockResolvedValueOnce({ granted: true, canAskAgain: true });
    const camera = () => <FramedCamera title="Scan" hint="Fit the label" onCaptured={jest.fn()} onClose={jest.fn()} />;
    await render(camera());
    await fireEvent.press(screen.getByText('Open Settings'));
    expect(settings).toHaveBeenCalledTimes(1);
    expect(mockRequest).not.toHaveBeenCalled();
    mockActive.mockReturnValue(false);
    await screen.rerender(camera());
    expect(screen.queryByTestId('preview')).toBeNull();
    mockActive.mockReturnValue(true);
    await screen.rerender(camera());
    expect(screen.getByTestId('preview')).toBeVisible();
  } finally {
    settings.mockRestore();
  }
});

it('explains a slow camera, keeps alternatives available and retries a failed start', async () => {
  mockPermission.mockResolvedValue({ granted: true, canAskAgain: true });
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
    mockPermission.mockResolvedValue({ granted: true, canAskAgain: true });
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
    mockPermission.mockResolvedValue({ granted: true, canAskAgain: true });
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
  await render(<FramedCamera title="Fault photo" hint="Show the fault display" manualLabel="Write note"
    onManual={manual} onCaptured={confirm} onClose={jest.fn()} />);
  expect(screen.getByText('Take a photo of the problem or choose one from this phone.')).toBeVisible();
  await fireEvent.press(screen.getByLabelText('Choose a photo'));
  expect(screen.getByText('Couldn’t open this photo. Try another photo.')).toBeVisible();
  expect(screen.getByLabelText('Choose a photo')).toBeEnabled();
  await fireEvent.press(screen.getByText('Write note'));
  expect(manual).toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
});

it('releases the lens while the gallery is open and restarts it when the picker is cancelled', async () => {
  mockPermission.mockResolvedValue({ granted: true, canAskAgain: true });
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

describe('a slow shutter', () => {
  const raw = { uri: 'file:///cache/Camera/one.jpg', width: 640, height: 480 };
  const photo: CapturedPhoto = {
    localUri: 'file:///pending/one.jpg', previewUri: 'file:///pending/one.jpg',
    localRef: 'local://one', kind: 'photo', contentType: 'image/jpeg', bytes: 3000,
  };
  const advance = async (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  const cancel = () => screen.getByRole('button', { name: 'Cancel shot' });

  beforeEach(() => {
    jest.useFakeTimers();
    mockPermission.mockResolvedValue({ granted: true, canAskAgain: true });
    jest.mocked(preparePhoto).mockResolvedValue(photo);
  });

  afterEach(() => { jest.useRealTimers(); });

  async function take(nameplate = false) {
    let finish!: (shot: Shot) => void;
    mockTake.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const accept = jest.fn();
    await render(<FramedCamera title="Scan" layout={nameplate ? 'nameplate' : undefined}
      hint="Fit the label" onCaptured={accept} onClose={jest.fn()} />);
    await fireEvent(screen.getByTestId('preview'), 'cameraReady');
    await fireEvent.press(screen.getByTestId('shutter'));
    expect(mockTake).toHaveBeenCalledTimes(1);
    return { accept, finish: () => finish(raw) };
  }

  it('keeps a late shot when the technician waits', async () => {
    const { accept, finish } = await take(true);
    await advance(7999);
    expect(screen.queryByText('Cancel shot')).toBeNull();
    expect(screen.getByLabelText('Photos')).toBeDisabled();
    await advance(1);
    expect(cancel()).toBeVisible();
    expect(screen.getByTestId('shutter')).toBeDisabled();
    await advance(17000);
    await act(async () => finish());
    expect(accept).toHaveBeenCalledWith(photo);
    expect(deleteFiles).toHaveBeenCalledWith([raw.uri]);
    expect(screen.queryByText('Cancel shot')).toBeNull();
  });

  it('restarts only on request and ignores the old camera during the retake', async () => {
    const { accept, finish } = await take();
    const first = screen.getByTestId('preview');
    await advance(8000);
    await fireEvent.press(cancel());
    expect(screen.getByTestId('preview')).not.toBe(first);
    expect(screen.getByLabelText('Photos')).toBeEnabled();
    expect(screen.getByTestId('shutter')).toBeDisabled();
    await fireEvent(screen.getByTestId('preview'), 'cameraReady');
    let retake!: () => void;
    mockTake.mockImplementationOnce(() => new Promise(resolve => { retake = () => resolve({ ...raw, uri: 'file:///two.jpg' }); }));
    await fireEvent.press(screen.getByTestId('shutter'));
    await act(async () => finish());
    expect(preparePhoto).not.toHaveBeenCalled();
    expect(deleteFiles).toHaveBeenCalledWith([raw.uri]);
    expect(screen.getByTestId('shutter')).toBeDisabled();
    await act(async () => retake());
    expect(accept).toHaveBeenCalledTimes(1);
    expect(preparePhoto).toHaveBeenCalledWith('file:///two.jpg', 640, 480);
  });

  it('removes the prepared file when cancelled during processing', async () => {
    let complete!: () => void;
    jest.mocked(preparePhoto).mockImplementationOnce(() => new Promise(resolve => { complete = () => resolve(photo); }));
    const { accept, finish } = await take();
    await act(async () => finish());
    await advance(8000);
    await fireEvent.press(cancel());
    await act(async () => complete());
    expect(accept).not.toHaveBeenCalled();
    expect(deleteFiles).toHaveBeenCalledWith([raw.uri]);
    expect(deleteFiles).toHaveBeenCalledWith([photo.localUri]);
  });
});
