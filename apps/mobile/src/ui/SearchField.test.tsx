import { fireEvent, render, screen } from '@testing-library/react-native';
import { createRef, useState } from 'react';
import { Keyboard, Platform, type TextInputInstance } from 'react-native';

import { SearchField } from './SearchField';

jest.mock('./Pressable', () => ({ PressableScale: jest.requireActual('react-native').Pressable }));
jest.mock('./Icon', () => ({ Icon: () => null }));

afterEach(() => jest.restoreAllMocks());

it.each([
  ['android', true, false, 1],
  ['android', true, true, 0],
  ['android', false, false, 0],
  ['ios', true, false, 0],
] as const)('clears a search on %s with focus=%s and keyboard visible=%s', async (os, focused, visible, releases) => {
  jest.replaceProperty(Platform, 'OS', os);
  jest.spyOn(Keyboard, 'isVisible').mockReturnValue(visible);
  const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => undefined);
  const input = createRef<TextInputInstance>();
  function Search() {
    const [value, setValue] = useState('E7');
    return <SearchField input={input} testID="search" label="Search" placeholder="Serial" value={value} onChange={setValue} />;
  }
  await render(<Search />);
  const field = screen.getByTestId('search');
  if (focused) await fireEvent(field, 'focus');
  await fireEvent.press(screen.getByRole('button', { name: 'Clear search' }));
  expect(field).toHaveDisplayValue('');
  expect(dismiss).toHaveBeenCalledTimes(releases);
  await fireEvent.changeText(field, '003-420');
  expect(field).toHaveDisplayValue('003-420');
});
