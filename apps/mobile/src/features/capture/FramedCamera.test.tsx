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
jest.mock('@/ui/haptics', () => ({ haptics: { tap: jest.fn(), press: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => ({
  View: jest.requireActual('react-native').View, createAnimatedComponent: (component: unknown) => component,
  useSharedValue: () => ({ set: jest.fn() }), useReducedMotion: () => true, useAnimatedStyle: () => ({}),
}));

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

beforeEach(() => { mockPermission.mockReturnValue({ granted: false, canAskAgain: true }); });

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
