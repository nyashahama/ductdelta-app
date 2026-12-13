import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Platform, type TextInputInstance } from 'react-native';

import { Sheet } from './Sheet';

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => ({ useReducedMotion: () => false }));
jest.mock('./Button', () => ({ IconButton: () => null }));

beforeEach(() => {
  jest.useFakeTimers();
  jest.replaceProperty(Platform, 'OS', 'android');
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

function request() {
  const focus = jest.fn();
  const input = { current: { focus } as unknown as TextInputInstance };
  const sheet = (visible = true) => <Sheet visible={visible} title="Note" focusOnShow={input} onClose={jest.fn()} />;
  return { focus, input, sheet };
}

it('opens the keyboard when Android ignores early focus during the dialog transition', async () => {
  const { focus, sheet } = request();
  let windowReady = false;
  let keyboard = false;
  focus.mockImplementation(() => { keyboard = windowReady; });
  await render(sheet());
  await fireEvent(screen.root!, 'show');
  await act(() => { jest.advanceTimersByTime(80); });
  windowReady = true;
  await act(() => { jest.advanceTimersByTime(300); });
  expect(keyboard).toBe(true);
  expect(focus).toHaveBeenCalledTimes(1);
});

it('never steals focus if the sheet is closed during the transition', async () => {
  const { focus, sheet } = request();
  await render(sheet());
  await fireEvent(screen.root!, 'show');
  await screen.rerender(sheet(false));
  await act(() => { jest.advanceTimersByTime(400); });
  expect(focus).not.toHaveBeenCalled();
});

it('does not reopen the keyboard on a different field', async () => {
  const { focus, input, sheet } = request();
  await render(sheet());
  await fireEvent(screen.root!, 'show');
  const next = jest.fn();
  input.current = { focus: next } as unknown as TextInputInstance;
  await act(() => { jest.advanceTimersByTime(400); });
  expect(focus).not.toHaveBeenCalled();
  expect(next).not.toHaveBeenCalled();
});

it('still focuses immediately when an iOS sheet is presented', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const { focus, sheet } = request();
  await render(sheet());
  await fireEvent(screen.root!, 'show');
  expect(focus).toHaveBeenCalledTimes(1);
});
