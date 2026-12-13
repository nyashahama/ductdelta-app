import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { EarlierAnswer } from './EarlierAnswer';
import { EarlierReading, ReadingLookup } from './EarlierReading';
import type { StepRecord } from './model';
import type { SavedReadingDraft } from './readingDraftStore';

jest.mock('./VisitPhoto', () => ({ VisitPhoto: () => null }));
jest.mock('expo-router', () => ({ router: {} }));
jest.mock('@/auth/session', () => ({ useSignedIn: () => ({ tenant: { unit_system: 'metric' } }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/haptics', () => ({ haptics: { tap: jest.fn(), press: jest.fn() } }));
jest.mock('react-native-reanimated', () => ({
  View: jest.requireActual('react-native').View,
  FadeIn: { duration: () => undefined },
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: () => ({ set: jest.fn() }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
}));

const draft: SavedReadingDraft = { cardSeq: 2, text: '3.50', unit: 'uF', savedAt: '2026-12-12T11:00:00Z' };
const step: StepRecord = {
  card: {
    kind: 'test', title: 'Fan reading', instruction: 'Read the meter',
    seq: 2, step_number: 1, for_seq: 1, safety: [], citations: [], hypotheses: [],
    unverified_claims: false, safety_added_by_server: false,
  },
  response: { kind: 'reading', seq: 3, quantity: { value: 4, unit: 'uF' } },
  correctedBy: { kind: 'reading', seq: 4, quantity: { value: 4.1, unit: 'uF' } },
  earlier: [],
};

const button = (name: string) => screen.getByRole('button', { name });

it('keeps the original text selectable after a note save fails and saves only on request', async () => {
  const close = jest.fn();
  const save = jest.fn().mockRejectedValueOnce(new Error('storage')).mockResolvedValueOnce(undefined);
  const text = 'The motor is noisy';
  await render(<EarlierAnswer step={step} text={text} onClose={close} saveNote={save} />);
  expect(screen.getByText(text)).toHaveProp('selectable', true);
  expect(screen.getByText('Step 1 · Fan reading')).toBeVisible();
  expect(screen.getByText('4.1 µF')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull();
  expect(save).not.toHaveBeenCalled();
  await fireEvent.press(button('Save as note'));
  expect(screen.getByText(/Couldn’t save the note/)).toBeVisible();
  expect(screen.getByText(text)).toBeVisible();
  expect(close).not.toHaveBeenCalled();
  await fireEvent.press(button('Save as note'));
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith(text);
  expect(close).toHaveBeenCalledTimes(1);
});

it('lets a technician review unsent text without posting to an ended visit', async () => {
  const close = jest.fn();
  await render(<EarlierAnswer text="Still noisy" onClose={close} />);
  expect(screen.getByText('Still noisy')).toHaveProp('selectable', true);
  expect(screen.queryByText('Save as note')).toBeNull();
  await fireEvent.press(button('View visit'));
  expect(close).toHaveBeenCalledTimes(1);
});

it('identifies the selected step and can retry or return to the visit if storage fails', async () => {
  const retry = jest.fn();
  const close = jest.fn();
  const lookup = (status: 'pending' | 'error') =>
    <ReadingLookup step={step} status={status} retry={retry} onClose={close} />;
  const rendered = await render(lookup('pending'));
  expect(screen.getByRole('progressbar', { name: 'Opening saved reading' })).toBeVisible();
  expect(screen.queryByText('Check again')).toBeNull();
  await rendered.rerender(lookup('error'));
  expect(screen.getByText('Step 1 · Fan reading')).toBeVisible();
  expect(screen.getByText('Couldn’t open the draft')).toBeVisible();
  await fireEvent.press(button('Check again'));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  await fireEvent.press(button('View visit'));
  expect(close).toHaveBeenCalledTimes(1);
});

it('explains a stale draft link without offering a new reading or deletion', async () => {
  const close = jest.fn();
  await render(<ReadingLookup step={step} status="success" retry={jest.fn()} onClose={close} />);
  expect(screen.getByText('Draft unavailable')).toBeVisible();
  expect(screen.queryByText('Delete this draft')).toBeNull();
  expect(screen.queryByText('Enter reading')).toBeNull();
  expect(screen.queryByText('Check again')).toBeNull();
  await fireEvent.press(button('View visit'));
  expect(close).toHaveBeenCalledTimes(1);
});

it('compares the saved precision with the latest correction and allows cancelling deletion', async () => {
  const discard = jest.fn();
  const close = jest.fn();
  await render(<EarlierReading step={step} draft={draft} discard={discard} onClose={close} />);
  expect(screen.getByText('Draft on this phone · 3.50 µF')).toBeVisible();
  expect(screen.getByText('Recorded · 4.1 µF')).toBeVisible();
  expect(screen.queryByText('Delete this draft')).toBeNull();
  await fireEvent.press(button('Discard draft'));
  expect(button('Delete this draft')).toBeEnabled();
  await fireEvent.press(button('Keep draft'));
  expect(screen.queryByText('Delete this draft')).toBeNull();
  expect(discard).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await fireEvent.press(button('Keep draft'));
  expect(close).toHaveBeenCalledTimes(1);
});

it('reports a failed discard and waits for the exact saved reading to be removed', async () => {
  let release!: (removed: boolean) => void;
  const pending = new Promise<boolean>(resolve => { release = resolve; });
  const discard = jest.fn().mockRejectedValueOnce(new Error('busy')).mockReturnValueOnce(pending);
  const close = jest.fn();
  await render(<EarlierReading step={step} draft={draft} discard={discard} onClose={close} />);
  await fireEvent.press(button('Discard draft'));
  await fireEvent.press(button('Delete this draft'));
  expect(await screen.findByText('Could not remove this draft. Try again.')).toBeVisible();
  expect(close).not.toHaveBeenCalled();
  await fireEvent.press(button('Delete this draft'));
  expect(button('Keep draft')).toBeDisabled();
  expect(button('Delete this draft')).toBeDisabled();
  await fireEvent.press(button('Delete this draft'));
  expect(discard).toHaveBeenCalledTimes(2);
  expect(discard).toHaveBeenLastCalledWith(draft);
  await act(async () => release(true));
  expect(close).toHaveBeenCalledTimes(1);
});
