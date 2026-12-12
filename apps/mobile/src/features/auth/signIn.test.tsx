import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { BackHandler, Keyboard } from 'react-native';

import SignIn from '@/app/sign-in';
import { NetworkError } from '@/api/errors';

const mockVerify = jest.fn();
const mockRequest = jest.fn();

jest.mock('@/auth/session', () => ({
  normalizeEmail: (s: string) => s.trim().toLowerCase(),
  useSession: () => ({ requestCode: mockRequest, verifyCode: mockVerify, state: { status: 'signedOut' } }),
}));
jest.mock('@/config', () => ({ apiConfigured: true }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/Photo', () => {
  const { View } = jest.requireActual('react-native');
  return { Photo: () => <View testID="illustration" /> };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('expo-router', () => ({ router: {} }));
jest.mock('react-native-reanimated', () => ({
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: (value: number) => ({ value }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
}));

afterEach(() => { jest.restoreAllMocks(); jest.clearAllMocks(); });

it('keeps the address and primary action available while the keyboard is up and on hardware back', async () => {
  const keyboard = jest.spyOn(Keyboard, 'addListener');
  const hardware = jest.spyOn(BackHandler, 'addEventListener');
  await render(<SignIn />);
  await fireEvent.changeText(screen.getByTestId('email'), 'Alex@example.test');
  expect(screen.getByTestId('illustration')).toBeTruthy();
  const show = keyboard.mock.calls.find(([name]) => name === 'keyboardDidShow')?.[1];
  const frame = { screenX: 0, screenY: 424, width: 390, height: 320 };
  await act(() => {
    show?.({ startCoordinates: frame, endCoordinates: frame, easing: 'keyboard', duration: 0, isEventFromThisApp: true });
  });
  expect(screen.queryByTestId('illustration')).toBeNull();
  expect(screen.queryByText('DuctDelta')).toBeNull();
  expect(screen.getByText('Welcome back')).toBeVisible();
  expect(screen.getByTestId('email')).toHaveDisplayValue('Alex@example.test');
  await fireEvent.press(screen.getByTestId('send-code'));
  expect(mockRequest).toHaveBeenCalledWith('alex@example.test');
  expect(screen.getByTestId('code')).toBeTruthy();
  const back = hardware.mock.calls.find(([name]) => name === 'hardwareBackPress')?.[1];
  await act(() => { expect(back?.({ type: 'hardwareBackPress', timeStamp: 1 })).toBe(true); });
  expect(screen.getByTestId('email')).toHaveDisplayValue('Alex@example.test');
});

it('keeps the six digits for a connection retry and displays the normalized address', async () => {
  mockVerify.mockRejectedValueOnce(new NetworkError('lost signal', false)).mockResolvedValueOnce(undefined);
  await render(<SignIn />);
  await fireEvent.changeText(screen.getByTestId('email'), ' Alex@example.test ');
  await fireEvent.press(screen.getByTestId('send-code'));
  expect(screen.getByText('alex@example.test')).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('code'), '123 456');
  await fireEvent.press(screen.getByText('Try sign-in again'));
  expect(mockVerify).toHaveBeenCalledTimes(2);
  expect(mockVerify.mock.calls[1]).toEqual(mockVerify.mock.calls[0]);
  expect(mockVerify.mock.calls[1]?.[1]).toBe('123456');
});
