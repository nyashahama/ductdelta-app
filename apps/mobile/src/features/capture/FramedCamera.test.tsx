import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { deleteFiles } from '@/offline/files';

import { FramedCamera } from './FramedCamera';
import { pickPhoto, type CapturedPhoto } from './photo';

jest.mock('expo-router', () => ({ useIsFocused: () => true }));
jest.mock('expo-camera', () => ({ useCameraPermissions: () => [{ granted: false, canAskAgain: true }] }));
jest.mock('@/offline/appState', () => ({ useAppActive: () => true }));
jest.mock('@/offline/files', () => ({ deleteFiles: jest.fn() }));
jest.mock('./photo', () => ({ pickPhoto: jest.fn() }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/haptics', () => ({ haptics: { tap: jest.fn(), press: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => ({
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: () => ({ set: jest.fn() }), useReducedMotion: () => true, useAnimatedStyle: () => ({}),
}));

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
