import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { Dimensions } from 'react-native';

import type { StoredStepCard } from '@/api/schemas';

import { ReadingInstrument } from './ReadingInstrument';
import { EnterReading, ReadingSheet } from './ReadingSheet';

const card: StoredStepCard = {
  kind: 'test', title: 'Supply temperature', instruction: 'Read the thermometer',
  expected: { unit: 'degF', value: 68, tolerance: 9 },
  seq: 2, step_number: 1, for_seq: 1, safety: [], citations: [], hypotheses: [],
  unverified_claims: false, safety_added_by_server: false,
};
const mockTenant = { unit_system: 'metric' };
jest.mock('@/auth/session', () => ({ useSignedIn: () => ({ tenant: mockTenant }) }));
jest.mock('expo-router', () => ({ useIsFocused: () => true }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/haptics', () => ({ haptics: { tap: jest.fn(), press: jest.fn() } }));
jest.mock('react-native-reanimated', () => ({
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: () => ({ set: jest.fn() }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
}));

afterEach(() => jest.restoreAllMocks());

it('keeps a blank keypad closed until the phone has checked for a saved value', async () => {
  const open = jest.fn();
  const retry = jest.fn();
  const entry = (status: 'pending' | 'error' | 'success') => <EnterReading status={status} open={open} retry={retry} />;
  const view = await render(entry('pending'));
  const check = screen.getByRole('button', { name: 'Checking for a draft' });
  expect(check).toBeDisabled();
  await fireEvent.press(check);
  await view.rerender(entry('error'));
  expect(screen.queryByTestId('enter-reading')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Check again' }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
  await view.rerender(entry('success'));
  await fireEvent.press(screen.getByRole('button', { name: 'Enter reading' }));
  expect(open).toHaveBeenCalledTimes(1);
});

it('lets a large-text user change the unit beside the value and return to all twelve keys', async () => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 568, scale: 1.375, fontScale: 1.5 });
  const submit = jest.fn();
  await render(<ReadingSheet visible card={card} onClose={jest.fn()} onSubmit={submit} />);
  expect(screen.getByRole('header', { name: card.title })).toBeVisible();
  expect(screen.queryByTestId('unit-degF')).toBeNull();
  await fireEvent.press(screen.getByTestId('key-6'));
  await fireEvent.press(screen.getByRole('button', { name: 'Change unit, °C', expanded: false }));
  await fireEvent.press(screen.getByTestId('unit-degF'));
  expect(screen.getByRole('button', { name: 'Change unit, °F', expanded: false })).toBeVisible();
  expect(screen.queryByTestId('unit-degC')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Reading help' }));
  expect(screen.getByText(card.instruction)).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Back to keypad' }));
  for (const key of '8.5') await fireEvent.press(screen.getByTestId('key-' + key));
  await fireEvent.press(screen.getByTestId('record-reading'));
  expect(submit).toHaveBeenCalledWith({ value: 68.5, unit: 'degF' }, false);
});

it('can dismiss unit choices and recover from an incompatible unit without losing digits', async () => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 520, scale: 1.375, fontScale: 1.5 });
  const back = jest.fn();
  await render(<ReadingSheet visible card={card} initialText="21" onClose={back} onSubmit={jest.fn()} />);
  const picker = () => screen.getByRole('button', { name: /Change unit/ });
  await fireEvent.press(picker());
  await fireEvent.press(screen.getByRole('button', { name: 'Close unit choices' }));
  expect(back).not.toHaveBeenCalled();
  await fireEvent.press(picker());
  await fireEvent.press(screen.getByText('Other unit'));
  await fireEvent.press(screen.getByTestId('unit-VAC'));
  expect(screen.getByTestId('record-reading')).toBeDisabled();
  expect(screen.getByText(/This step needs/)).toBeVisible();
  await fireEvent.press(picker());
  await fireEvent.press(screen.getByTestId('unit-degC'));
  expect(screen.getByTestId('reading-value')).toHaveTextContent('21');
  expect(screen.getByTestId('record-reading')).toBeEnabled();
});

it('keeps a long quantity readable without repeating it across two lines of the short keypad action', async () => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 520, scale: 1.375, fontScale: 1.5 });
  const submit = jest.fn();
  await render(<ReadingSheet visible card={card} initialText="21.5962416" onClose={jest.fn()} onSubmit={submit} />);
  expect(screen.getByTestId('reading-value')).toHaveTextContent('21.5962416');
  const record = screen.getByRole('button', { name: 'Record reading' });
  expect(record).toHaveProp('accessibilityHint', '21.5962416 °C');
  await fireEvent.press(record);
  expect(submit).toHaveBeenCalledWith({ value: 21.5962416, unit: 'degC' }, false);
});

it('keeps consecutive keypad events in order before the next frame and saves the displayed amount', async () => {
  const submit = jest.fn();
  const draft = jest.fn();
  await render(<ReadingSheet visible card={card} onClose={jest.fn()} onSubmit={submit} onChange={draft} />);
  await act(async () => {
    for (const key of '5.01') await fireEvent.press(screen.getByTestId('key-' + key));
  });
  expect(screen.getByTestId('reading-value')).toHaveTextContent('5.01');
  expect(draft.mock.calls.map(([text]) => text)).toEqual(['5', '5.', '5.0', '5.01']);
  await fireEvent.press(screen.getByTestId('record-reading'));
  expect(submit).toHaveBeenCalledWith({ value: 5.01, unit: 'degC' }, false);
});

it('shows the full resistance on the meter and confirmation before submission', async () => {
  const resistance: StoredStepCard = { ...card, expected: { value: 10.5, tolerance: 1.5, unit: 'ohm' } };
  const submit = jest.fn();
  await render(<ReadingSheet visible card={resistance} initialText="100000000" onClose={jest.fn()} onSubmit={submit} />);
  for (const digit of '0000') await fireEvent.press(screen.getByTestId('key-' + digit));
  expect(screen.getByTestId('reading-value')).toHaveTextContent('1000000000000');
  const confirm = screen.getByTestId('confirm-out-of-range');
  expect(confirm).toHaveTextContent(/Check 1000000000000 Ω on the meter/);
  expect(screen.queryByTestId('record-reading')).toBeNull();
  await fireEvent.press(confirm);
  await fireEvent.press(screen.getByTestId('record-reading'));
  expect(submit).toHaveBeenCalledWith({ value: 1e12, unit: 'ohm' }, true);
});

it.each([[320, 568], [390, 844]])('separates the meter value from the distance outside its range at %i × %i', async (width, height) => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width, height, scale: 2, fontScale: 1 });
  const renderValue = (value: number) => <ReadingInstrument card={card} reading={{ unit: 'degC', value }} saved />;
  const view = await render(renderValue(14));
  expect(screen.getByTestId('instrument-value')).toHaveTextContent('14');
  expect(screen.getByText('1 °C below range')).toBeVisible();
  expect(screen.getByText('Expected 15–25 °C')).toBeVisible();
  await view.rerender(renderValue(27));
  expect(screen.getByTestId('instrument-value')).toHaveTextContent('27');
  expect(screen.getByText('2 °C above range')).toBeVisible();
  await view.rerender(renderValue(25));
  expect(screen.getByText('Within range')).toBeVisible();
});

it('distinguishes a small tolerance from a single point on the instrument', async () => {
  const expected = { unit: 'VAC' as const, value: 12, tolerance: 0.0002 };
  await render(<ReadingInstrument card={{ ...card, expected }} reading={{ unit: 'VAC', value: 12.0001 }} saved />);
  expect(screen.getByText('Expected 12 ± 0.0002 V AC')).toBeVisible();
  expect(screen.getByText('Within range')).toBeVisible();
});

it('keeps a nonzero reference that is smaller than one display increment', async () => {
  const expected = { unit: 'A' as const, value: 0.00001 };
  await render(<ReadingInstrument card={{ ...card, expected }} reading={{ unit: 'A', value: 0.00001 }} saved />);
  expect(screen.getByText('Expected 0.00001 A')).toBeVisible();
  expect(screen.queryByText('Within range')).toBeNull();
});

it('reads the full difference when there is only space for the direction beside a short keypad', async () => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 568, scale: 2, fontScale: 1 });
  await render(<ReadingSheet visible card={card} initialUnit="degC" initialText="14" onClose={jest.fn()} onSubmit={jest.fn()} />);
  expect(screen.getByTestId('reading-value')).toHaveTextContent('14');
  expect(screen.getByLabelText('1 °C below the expected range')).toHaveTextContent('Below range');
});

it('keeps the typed precision and unit visible on an unfinished instrument', async () => {
  const unfinished = { unit: 'degC', text: '0.123456789012345' } as const;
  const view = await render(<ReadingInstrument card={card} draft={unfinished} reading={null} saved />);
  expect(screen.getByTestId('instrument-value')).toHaveTextContent(unfinished.text);
  expect(screen.getByText('°C')).toBeVisible();
  await view.rerender(<ReadingInstrument card={card} draft={{ unit: 'degC', text: '2.00' }} reading={{ unit: 'degC', value: 2 }} saved />);
  expect(screen.getByTestId('instrument-value')).toHaveTextContent('2.00');
});

it('retries a failed draft without submitting it or resetting the open keypad', async () => {
  const submit = jest.fn();
  const props = { visible: true, card, onSubmit: submit, onClose: jest.fn() };
  const view = await render(<ReadingSheet {...props} initialText="3.56" />);
  await fireEvent.press(screen.getByTestId('key-7'));
  const retry = jest.fn();
  await view.rerender(<ReadingSheet {...props} initialText="3.56" retrySave={retry} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Retry saving draft' }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(submit).not.toHaveBeenCalled();
  await view.rerender(<ReadingSheet {...props} />);
  expect(screen.getByRole('header', { name: card.title })).toBeVisible();
  expect(screen.getByTestId('reading-value')).toHaveTextContent('3.567');
});

it('blocks an overlong entry until the technician corrects it', async () => {
  const submit = jest.fn();
  await render(<ReadingSheet visible card={card} initialText="0.12345678901234" onClose={jest.fn()} onSubmit={submit} />);
  await fireEvent.press(screen.getByTestId('key-5'));
  expect(screen.getByTestId('reading-value')).toHaveTextContent('0.123456789012345');
  const record = screen.getByTestId('record-reading');
  expect(record).toBeDisabled();
  expect(record).toHaveTextContent('Use up to 15 digits');
  await fireEvent.press(record);
  expect(submit).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('key-back'));
  await fireEvent.press(screen.getByTestId('record-reading'));
  expect(submit).toHaveBeenCalledWith({ value: 0.12345678901234, unit: 'degC' }, false);
});

it('does not submit the old reading before a new digit is displayed', async () => {
  const submit = jest.fn();
  await render(<ReadingSheet visible card={card} initialText="5" onClose={jest.fn()} onSubmit={submit} />);
  await act(async () => {
    await fireEvent.press(screen.getByTestId('key-1'));
    await fireEvent.press(screen.getByTestId('record-reading'));
  });
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByTestId('reading-value')).toHaveTextContent('51');
  await fireEvent.press(screen.getByTestId('record-reading'));
  expect(submit).toHaveBeenCalledWith({ value: 51, unit: 'degC' }, false);
});

it('only offers a correction when the number or meter unit has changed', async () => {
  const previous = { value: 68, unit: 'degF' } as const;
  const submit = jest.fn();
  await render(<ReadingSheet visible card={card} onClose={jest.fn()} onSubmit={submit} previous={previous} initial={previous} />);
  const save = screen.getByTestId('record-reading');
  expect(save).toBeDisabled();
  await fireEvent.press(screen.getByTestId('key-.'));
  await fireEvent.press(screen.getByTestId('key-0'));
  expect(save).toBeDisabled();
  await fireEvent.press(screen.getByTestId('unit-degC'));
  expect(save).toBeEnabled();
  await fireEvent.press(screen.getByTestId('unit-degF'));
  expect(save).toBeDisabled();
  await fireEvent.press(screen.getByTestId('key-1'));
  await fireEvent.press(save);
  expect(submit).toHaveBeenCalledWith({ value: 68.01, unit: 'degF' }, false);
});

it('uses company units for a new reading and accepts a meter in the other unit', async () => {
  const submit = jest.fn();
  await render(<ReadingSheet visible card={card} onClose={jest.fn()} onSubmit={submit} />);
  expect(screen.getByText('15–25 °C expected')).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: '°C', selected: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByTestId('unit-degF'));
  expect(screen.getByText('59–77 °F expected')).toBeOnTheScreen();
  await fireEvent.press(screen.getByTestId('key-6'));
  await fireEvent.press(screen.getByTestId('key-8'));
  expect(screen.getByText('Within range')).toBeOnTheScreen();
  await fireEvent.press(screen.getByTestId('record-reading'));
  expect(submit).toHaveBeenCalledWith({ value: 68, unit: 'degF' }, false);
});

it('keeps a draft and a fixed recheck in their original unit', async () => {
  const submit = jest.fn();
  const props = { visible: true, card, onClose: jest.fn(), onSubmit: submit };
  const view = await render(<ReadingSheet {...props} initialUnit="degF" initialText="68." />);
  expect(screen.getByRole('button', { name: '°F', selected: true })).toBeOnTheScreen();
  expect(screen.getByTestId('reading-value')).toHaveTextContent('68.');
  await view.unmount();
  await render(<ReadingSheet {...props} fixedUnit="degF" />);
  expect(screen.queryByTestId('unit-degC')).toBeNull();
  expect(screen.getByText('59–77 °F expected')).toBeOnTheScreen();
  await fireEvent.press(screen.getByTestId('key-7'));
  await fireEvent.press(screen.getByTestId('key-0'));
  await fireEvent.press(screen.getByTestId('record-reading'));
  expect(submit).toHaveBeenCalledWith({ value: 70, unit: 'degF' }, false);
});
