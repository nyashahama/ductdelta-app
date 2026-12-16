import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { BackHandler, Dimensions, Keyboard, Linking, Platform } from 'react-native';

import SignIn from '@/app/sign-in';
import { ApiError, NetworkError } from '@/api/errors';

const mockVerify = jest.fn();
const mockRequest = jest.fn();
const mockSessionReason = jest.fn();

jest.mock('@/auth/session', () => ({
  normalizeEmail: (s: string) => s.trim().toLowerCase(),
  useSession: () => ({ requestCode: mockRequest, verifyCode: mockVerify, state: { status: 'signedOut', reason: mockSessionReason() } }),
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

afterEach(() => { mockSessionReason.mockReset(); jest.useRealTimers(); jest.restoreAllMocks(); jest.clearAllMocks(); });

it('directs earlier work to the original server and still lets the technician request a code', async () => {
  mockSessionReason.mockReturnValue('serverChanged');
  await render(<SignIn />);
  expect(screen.getByText('Server changed')).toBeVisible();
  expect(screen.getByText(/original server/)).toBeVisible();
  expect(screen.queryByText(/send your saved changes/)).toBeNull();
  expect(screen.queryByTestId('illustration')).toBeNull();
  await fireEvent.changeText(screen.getByTestId('email'), 'Alex@example.test');
  await fireEvent.press(screen.getByRole('button', { name: 'Send code' }));
  expect(mockRequest).toHaveBeenCalledWith('alex@example.test');
  expect(screen.getByTestId('code')).toBeVisible();
});

it('releases stale Android focus on a second tap after hiding the keyboard, keeping the address', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const visible = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false);
  const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => undefined);
  await render(<SignIn />);
  const field = screen.getByTestId('email');
  await fireEvent.press(field);
  await fireEvent(field, 'focus');
  visible.mockReturnValue(true);
  await fireEvent.changeText(field, 'tech@example.test');
  await fireEvent.press(field);
  expect(dismiss).not.toHaveBeenCalled();
  visible.mockReturnValue(false);
  await fireEvent.press(field);
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(field).toHaveDisplayValue('tech@example.test');
});

it('gives the email field and action the screen space on a short phone with large text', async () => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 568, scale: 1.375, fontScale: 1.5 });
  await render(<SignIn />);
  expect(screen.queryByTestId('illustration')).toBeNull();
  expect(screen.getByText('Enter your work email to receive a sign-in code.')).toBeVisible();
  await fireEvent.changeText(screen.getByTestId('email'), 'Alex@example.test');
  expect(screen.getByRole('button', { name: 'Send code' })).toBeEnabled();
});

it('keeps the action beside the address on a short phone with the keyboard up', async () => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 568, scale: 1.375, fontScale: 1.5 });
  const keyboard = jest.spyOn(Keyboard, 'addListener');
  await render(<SignIn />);
  await fireEvent.changeText(screen.getByTestId('email'), 'Alex@example.test');
  const show = keyboard.mock.calls.find(([name]) => name === 'keyboardDidShow')?.[1];
  const frame = { screenX: 0, screenY: 321, width: 320, height: 247 };
  await act(() => {
    show?.({ startCoordinates: frame, endCoordinates: frame, easing: 'keyboard', duration: 0, isEventFromThisApp: true });
  });
  expect(screen.queryByText('Welcome back')).toBeNull();
  expect(screen.queryByText(/Enter your work email/)).toBeNull();
  expect(screen.getByTestId('email')).toHaveDisplayValue('Alex@example.test');
  expect(screen.getByRole('button', { name: 'Send code' })).toBeEnabled();
});

it.each([
  ['incomplete', null, 'Invalid email.', 'Enter the email address your company invited.'],
  ['alex@example.test', new NetworkError('no route'), 'No connection.', 'No connection. Reconnect and try again.'],
  ['alex@example.test', new NetworkError('timeout', true), 'Timed out.', 'The connection timed out. Check your signal and try again.'],
] as const)('keeps a brief error beside the email action and restores the full guidance when the keyboard closes (%s, %s)', async (address, failure, brief, full) => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 568, scale: 1.375, fontScale: 2 });
  jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
  const keyboard = jest.spyOn(Keyboard, 'addListener');
  if (failure) mockRequest.mockRejectedValueOnce(failure);
  await render(<SignIn />);
  await fireEvent.changeText(screen.getByTestId('email'), address);
  await fireEvent.press(screen.getByTestId('send-code'));
  expect(screen.getByText(brief)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Send code' })).toBeEnabled();
  expect(mockRequest).toHaveBeenCalledTimes(failure ? 1 : 0);
  const hide = keyboard.mock.calls.find(([name]) => name === 'keyboardDidHide')?.[1];
  const frame = { screenX: 0, screenY: 568, width: 320, height: 0 };
  await act(() => {
    hide?.({ startCoordinates: frame, endCoordinates: frame, easing: 'keyboard', duration: 0, isEventFromThisApp: true });
  });
  expect(screen.getByText(full)).toBeVisible();
  expect(screen.getByTestId('email')).toHaveDisplayValue(address);
});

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

it('keeps one code heading and a route back to the entered address on a short screen', async () => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 480, scale: 1, fontScale: 1 });
  jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false);
  await render(<SignIn />);
  await fireEvent.changeText(screen.getByTestId('email'), 'Alex@example.test');
  await fireEvent.press(screen.getByTestId('send-code'));
  expect(screen.getAllByRole('header')).toHaveLength(1);
  expect(screen.getByRole('header', { name: 'Check your email' })).toBeVisible();
  expect(screen.getByRole('button', { name: /Send a new code/ })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Verify & sign in' })).toBeDisabled();
  await fireEvent.press(screen.getByRole('button', { name: 'Change email' }));
  expect(screen.getByTestId('email')).toHaveDisplayValue('Alex@example.test');
});

it('keeps a short expiry hint, resend timer and rejected code recovery with a large keypad', async () => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 568, scale: 1.375, fontScale: 1.5 });
  jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
  mockVerify.mockRejectedValueOnce(new ApiError(401, { code: 'unauthorized' }));
  await render(<SignIn />);
  await fireEvent.changeText(screen.getByTestId('email'), 'Alex@example.test');
  await fireEvent.press(screen.getByTestId('send-code'));
  expect(screen.getByRole('header', { name: 'Email code' })).toBeVisible();
  expect(screen.getByText('Use within 10 min')).toBeVisible();
  expect(screen.getByRole('button', { name: /^Resend in [0-9]+s$/ })).toBeDisabled();
  await fireEvent.changeText(screen.getByTestId('code'), '123456');
  expect(screen.getByText('Try the latest code.')).toBeVisible();
  expect(screen.getByTestId('code')).toHaveDisplayValue('');
  await fireEvent.press(screen.getByRole('button', { name: 'Change email' }));
  expect(screen.getByTestId('email')).toHaveDisplayValue('Alex@example.test');
});

it('keeps the rejection beside the digits and resend while the keypad is open', async () => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 568, scale: 1.375, fontScale: 1 });
  jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
  mockVerify.mockRejectedValueOnce(new ApiError(401, { code: 'unauthorized' }));
  await render(<SignIn />);
  await fireEvent.changeText(screen.getByTestId('email'), 'Alex@example.test');
  await fireEvent.press(screen.getByTestId('send-code'));
  await fireEvent.changeText(screen.getByTestId('code'), '123456');
  expect(screen.getByTestId('code')).toHaveDisplayValue('');
  expect(screen.getByText('alex@example.test')).toBeVisible();
  expect(screen.getByText(/Enter the newest code/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Verify & sign in' })).toBeNull();
  expect(screen.getByRole('button', { name: /Send a new code/ })).toBeDisabled();
  expect(screen.getAllByRole('header')).toHaveLength(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Change email' }));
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

it('allows another code after the resend delay passes while the phone is in the email app', async () => {
  jest.useFakeTimers();
  await render(<SignIn />);
  await fireEvent.changeText(screen.getByTestId('email'), 'alex@example.test');
  await fireEvent.press(screen.getByTestId('send-code'));
  expect(screen.getByRole('button', { name: 'Send a new code in 30s' })).toBeDisabled();
  // RN can suspend JavaScript in the background. Only one timer tick
  // arrives when the technician returns to the app.
  jest.setSystemTime(Date.now() + 45_000);
  await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
  await fireEvent.press(screen.getByRole('button', { name: 'Send a new code' }));
  expect(mockRequest).toHaveBeenCalledTimes(2);
});

it('respects the wait for verification even on automatic entry, without losing the digits', async () => {
  jest.useFakeTimers();
  mockVerify.mockRejectedValueOnce(new ApiError(429, { code: 'rate_limited' }, 90));
  await render(<SignIn />);
  await fireEvent.changeText(screen.getByTestId('email'), 'alex@example.test');
  await fireEvent.press(screen.getByTestId('send-code'));
  await fireEvent.changeText(screen.getByTestId('code'), '123456');
  expect(screen.getByRole('button', { name: 'Try again in 2 min' })).toBeDisabled();
  await fireEvent.changeText(screen.getByTestId('code'), '654321');
  expect(mockVerify).toHaveBeenCalledTimes(1);
  jest.setSystemTime(Date.now() + 90_000);
  await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
  await fireEvent.press(screen.getByRole('button', { name: 'Verify & sign in' }));
  expect(mockVerify).toHaveBeenLastCalledWith('alex@example.test', '654321');
  expect(mockVerify).toHaveBeenCalledTimes(2);
});

it('allows a different technician to request a code if the first address is rate limited', async () => {
  mockRequest.mockRejectedValueOnce(new ApiError(429, { code: 'rate_limited' }, 1500));
  await render(<SignIn />);
  await fireEvent.changeText(screen.getByTestId('email'), 'alex@example.test');
  await fireEvent.press(screen.getByTestId('send-code'));
  expect(screen.getByTestId('send-code')).toBeDisabled();
  await fireEvent.changeText(screen.getByTestId('email'), 'other@example.test');
  await fireEvent.press(screen.getByTestId('send-code'));
  expect(mockRequest).toHaveBeenCalledWith('other@example.test');
});

it('offers a private invitation request and keeps instructions if mail cannot open', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no mail'));
  await render(<SignIn />);
  await fireEvent.changeText(screen.getByTestId('email'), 'alex@example.test');
  await fireEvent.press(screen.getByText('No invite or code?'));
  await fireEvent.press(screen.getByText('Email your administrator'));
  expect(open).toHaveBeenCalledWith(expect.stringMatching(/^mailto:\?subject=/));
  expect(open.mock.calls[0]?.[0]).not.toContain('alex');
  expect(await screen.findByText(/Couldn’t open email/)).toBeVisible();
  expect(mockRequest).not.toHaveBeenCalled();
});
