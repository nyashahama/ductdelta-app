import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Dimensions, Keyboard, Platform, Text, TextInput } from 'react-native';

import { Screen } from './Screen';

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24, bottom: 48 }) }));

afterEach(() => jest.restoreAllMocks());

it('keeps an edit and the primary action in reach on a short Android screen while typing', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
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
