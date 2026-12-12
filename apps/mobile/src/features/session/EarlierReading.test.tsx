import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { EarlierReading } from './EarlierReading';
import type { StepRecord } from './model';
import type { SavedReadingDraft } from './readingDraftStore';

jest.mock('./VisitPhoto', () => ({ VisitPhoto: () => null }));
jest.mock('expo-router', () => ({ router: {} }));
jest.mock('@/auth/session', () => ({ useSignedIn: () => ({ tenant: { unit_system: 'metric' } }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/haptics', () => ({ haptics: { tap: jest.fn(), press: jest.fn() } }));
jest.mock('react-native-reanimated', () => ({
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
