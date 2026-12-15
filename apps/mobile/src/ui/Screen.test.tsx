import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Dimensions, Keyboard, Platform, Text, TextInput, type ScrollViewInstance, type ViewInstance } from 'react-native';

import { Screen } from './Screen';

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24, bottom: 48 }) }));

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it.each(['android', 'ios'] as const)('keeps an edit and the primary action in reach on a short %s screen while typing', async os => {
  jest.replaceProperty(Platform, 'OS', os);
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 568, scale: 1.375, fontScale: 1.5 });
  const keyboard = jest.spyOn(Keyboard, 'addListener');
  await render(
    <Screen footer={<Text>Save</Text>} secondaryAction={<Text>Cancel</Text>}>
      <TextInput accessibilityLabel="Work completed" />
    </Screen>,
  );
  const input = screen.getByLabelText('Work completed');
  expect(screen.getByText('Cancel')).toBeVisible();
  const show = keyboard.mock.calls.find(([name]) => name === 'keyboardDidShow')?.[1];
  const hide = keyboard.mock.calls.find(([name]) => name === 'keyboardDidHide')?.[1];
  const frame = { screenX: 0, screenY: 273, width: 320, height: 295 };
  const event = { startCoordinates: frame, endCoordinates: frame, easing: 'keyboard' as const, duration: 0, isEventFromThisApp: true };
  await act(() => { show?.(event); });
  await fireEvent.changeText(input, 'Checked the fan');
  expect(screen.queryByText('Cancel')).toBeNull();
  expect(screen.getByText('Save')).toBeVisible();
  await act(() => { hide?.(event); });
  expect(screen.getByText('Cancel')).toBeVisible();
  expect(screen.getByLabelText('Work completed')).toHaveDisplayValue('Checked the fan');
});

it('raises the entire iOS form above the keyboard under both the stack and the screen header', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 568, scale: 2, fontScale: 1 });
  const keyboard = jest.spyOn(Keyboard, 'addListener');
  await render(
    <Screen testID="repair" footer={<Text>Save</Text>}>
      <TextInput accessibilityLabel="Work completed" />
    </Screen>,
  );
  const form = screen.getByTestId('repair');
  // The stack occupies 78 points and the local header another 48.
  await fireEvent(form, 'layout', { persist: jest.fn(), nativeEvent: { layout: { x: 0, y: 48, width: 320, height: 442 } } });
  const show = keyboard.mock.calls.find(([name]) => name === 'keyboardWillShow')?.[1];
  const hide = keyboard.mock.calls.find(([name]) => name === 'keyboardWillHide')?.[1];
  const frame = { screenX: 0, screenY: 273, width: 320, height: 295 };
  const event = { startCoordinates: frame, endCoordinates: frame, easing: 'keyboard' as const, duration: 0, isEventFromThisApp: true };
  await act(async () => { show?.(event); });
  expect(form).toHaveStyle({ paddingBottom: 295 });
  await act(async () => { hide?.(event); });
  expect(form).toHaveStyle({ paddingBottom: 0 });
});

it.each(['android', 'ios'] as const)('reveals the focused %s input on resize without moving another form or a visible input', async os => {
  jest.replaceProperty(Platform, 'OS', os);
  const ref: { current: ScrollViewInstance | null } = { current: null };
  const showFeedback = jest.fn().mockReturnValue(false);
  const field: { current: ViewInstance | null } = { current: null };
  await render(
    <Screen scrollLabel="Report" scrollProps={{ ref, showFeedback, field }} footer={<Text>Save</Text>}>
      <TextInput accessibilityLabel="Work completed" />
    </Screen>,
  );
  const list = screen.getByLabelText('Report');
  const scrollTo = jest.fn();
  const contains = jest.fn().mockReturnValue(false);
  const input = { getBoundingClientRect: () => ({ top: 238, bottom: 318, height: 80 }) } as ViewInstance;
  jest.spyOn(TextInput.State, 'currentlyFocusedInput').mockReturnValue(input);
  let height = 160;
  ref.current = {
    contains, scrollTo, scrollTop: 20,
    getBoundingClientRect: () => ({ top: 80, bottom: 80 + height, height }),
  } as unknown as ScrollViewInstance;
  jest.useFakeTimers();
  const resize = async () => {
    await fireEvent(list, 'layout', { persist: jest.fn(), nativeEvent: { layout: { x: 0, y: 0, width: 320, height } } });
    jest.advanceTimersByTime(32);
  };
  await resize();
  expect(scrollTo).not.toHaveBeenCalled();
  contains.mockReturnValue(true);
  showFeedback.mockReturnValueOnce(true);
  await resize();
  expect(scrollTo).not.toHaveBeenCalled();
  await resize();
  expect(scrollTo).toHaveBeenCalledWith({ y: 114, animated: false });
  // Include the label and the saved message when they both fit.
  const ownsInput = jest.fn().mockReturnValue(true);
  field.current = {
    contains: ownsInput,
    getBoundingClientRect: () => ({ top: 208, bottom: 348, height: 140 }),
  } as unknown as ViewInstance;
  await resize();
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 138, animated: false });
  // A taller keyboard or a different field must still prioritise the active input.
  height = 120;
  await resize();
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 154, animated: false });
  ownsInput.mockReturnValue(false);
  height = 160;
  await resize();
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 114, animated: false });
  height = 320;
  await resize();
  expect(scrollTo).toHaveBeenCalledTimes(4);
});

it.each(['android', 'ios'] as const)('keeps feedback for a later %s field visible when the keyboard opens', async os => {
  jest.replaceProperty(Platform, 'OS', os);
  const ref: { current: ScrollViewInstance | null } = { current: null };
  const showFeedback = jest.fn().mockReturnValue(false);
  await render(
    <Screen scrollLabel="Report" scrollProps={{ ref, showFeedback }}>
      <TextInput accessibilityLabel="Part number" />
    </Screen>,
  );
  const scrollTo = jest.fn();
  const group = {
    contains: (node: unknown) => node === input,
    getBoundingClientRect: () => ({ top: 446, bottom: 612, height: 166 }),
  };
  const input = {
    parentElement: group, getBoundingClientRect: () => ({ top: 482, bottom: 559, height: 77 }),
  } as unknown as ViewInstance;
  jest.spyOn(TextInput.State, 'currentlyFocusedInput').mockReturnValue(input);
  ref.current = {
    contains: () => true, scrollTo, scrollTop: 20,
    getBoundingClientRect: () => ({ top: 110, bottom: 581, height: 471 }),
  } as unknown as ScrollViewInstance;
  jest.useFakeTimers();
  await fireEvent(screen.getByLabelText('Report'), 'layout', {
    persist: jest.fn(), nativeEvent: { layout: { x: 0, y: 110, width: 540, height: 471 } },
  });
  jest.advanceTimersByTime(32);
  // The input fits already, but the two-line explanation below it does not.
  expect(scrollTo).toHaveBeenCalledWith({ y: 67, animated: false });

  // Switching from Qty with the keyboard up may not resize the form.
  scrollTo.mockClear();
  await fireEvent(screen.getByLabelText('Report'), 'focus', { target: input });
  jest.advanceTimersByTime(32);
  expect(scrollTo).toHaveBeenCalledWith({ y: 67, animated: false });
});

it('keeps the Android description hint above Save after the keyboard finishes resizing the form', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const ref: { current: ScrollViewInstance | null } = { current: null };
  await render(
    <Screen scrollLabel="Report" scrollProps={{ ref }} footer={<Text>Save</Text>}>
      <TextInput accessibilityLabel="Description, part 2" />
    </Screen>,
  );
  // During resize Android overrides an early scroll to put the end of the
  // input at the bottom of the viewport. Its hint extends below the input.
  let offset = 853;
  const group = {
    contains: (node: unknown) => node === input,
    getBoundingClientRect: () => ({ top: 1196 - offset, bottom: 1302 - offset, height: 106 }),
  };
  const input = {
    parentElement: group,
    getBoundingClientRect: () => ({ top: 1222 - offset, bottom: 1278 - offset, height: 56 }),
  } as unknown as ViewInstance;
  jest.spyOn(TextInput.State, 'currentlyFocusedInput').mockReturnValue(input);
  ref.current = {
    contains: (node: unknown) => node === input,
    get scrollTop() { return offset; },
    scrollTo: ({ y }: { y: number }) => { offset = y; },
    getBoundingClientRect: () => ({ top: 80, bottom: 423, height: 343 }),
  } as unknown as ScrollViewInstance;
  jest.useFakeTimers();
  await fireEvent(screen.getByLabelText('Report'), 'layout', {
    persist: jest.fn(), nativeEvent: { layout: { x: 0, y: 80, width: 393, height: 343 } },
  });
  offset = 856;
  jest.advanceTimersByTime(32);
  expect(group.getBoundingClientRect().bottom).toBeLessThanOrEqual(423);
  expect(group.getBoundingClientRect().top).toBeGreaterThanOrEqual(80);
});
