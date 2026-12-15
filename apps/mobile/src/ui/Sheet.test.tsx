import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Keyboard, Platform, type TextInputInstance } from 'react-native';

import { Sheet } from './Sheet';

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => ({ useReducedMotion: () => false }));
jest.mock('./Button', () => ({ IconButton: () => null }));

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false);
  jest.replaceProperty(Platform, 'OS', 'android');
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

function request() {
  let focused = false;
  const focus = jest.fn(() => { focused = true; });
  const blur = jest.fn(() => { focused = false; });
  const input = { current: { focus, blur, isFocused: () => focused } as unknown as TextInputInstance };
  const sheet = (visible = true) => <Sheet visible={visible} title="Note" focusOnShow={input} onClose={jest.fn()} />;
  return { focus, blur, input, sheet };
}

it('releases stale focus once if Android focused the field without showing the keyboard', async () => {
  const { focus, blur, sheet } = request();
  await render(sheet());
  await fireEvent(screen.root!, 'show');
  expect(focus).toHaveBeenCalledTimes(1);
  await act(() => { jest.advanceTimersByTime(400); });
  expect(blur).toHaveBeenCalledTimes(1);
  expect(focus).toHaveBeenCalledTimes(2);
  expect(blur.mock.invocationCallOrder[0]).toBeLessThan(focus.mock.invocationCallOrder[1]!);
});

it('leaves typing alone when the keyboard opened on the first request', async () => {
  const { focus, blur, sheet } = request();
  await render(sheet());
  await fireEvent(screen.root!, 'show');
  jest.mocked(Keyboard.isVisible).mockReturnValue(true);
  await act(() => { jest.advanceTimersByTime(400); });
  expect(blur).not.toHaveBeenCalled();
  expect(focus).toHaveBeenCalledTimes(1);
});

it.each(['closed', 'replaced', 'blurred', 'unmounted'])('cancels keyboard recovery when the field is %s', async reason => {
  const { focus, blur, input, sheet } = request();
  await render(sheet());
  await fireEvent(screen.root!, 'show');
  const next = jest.fn();
  if (reason === 'closed') await screen.rerender(sheet(false));
  if (reason === 'replaced') input.current = { focus: next } as unknown as TextInputInstance;
  if (reason === 'blurred') blur();
  if (reason === 'unmounted') await screen.unmount();
  await act(() => { jest.advanceTimersByTime(400); });
  expect(focus).toHaveBeenCalledTimes(1);
  expect(next).not.toHaveBeenCalled();
});

it.each(['open', 'closed', 'replaced'])('recovers focus intercepted by the departing web menu only for the still-open field (%s)', async state => {
  jest.replaceProperty(Platform, 'OS', 'web');
  const { focus, input, sheet } = request();
  focus.mockImplementationOnce(() => {});
  await render(sheet());
  await fireEvent(screen.root!, 'show');
  expect(focus).toHaveBeenCalledTimes(1);
  if (state === 'closed') await screen.rerender(sheet(false));
  const replacement = jest.fn();
  if (state === 'replaced') input.current = { focus: replacement } as unknown as TextInputInstance;
  await act(() => { jest.advanceTimersByTime(20); });
  expect(focus).toHaveBeenCalledTimes(state === 'open' ? 2 : 1);
  expect(replacement).not.toHaveBeenCalled();
});

it('still focuses immediately when an iOS sheet is presented', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const { focus, sheet } = request();
  await render(sheet());
  await fireEvent(screen.root!, 'show');
  expect(focus).toHaveBeenCalledTimes(1);
});
