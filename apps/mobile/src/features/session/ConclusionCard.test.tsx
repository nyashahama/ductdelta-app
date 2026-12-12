import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';

import type { StoredStepCard } from '@/api/schemas';

import { ConclusionCard } from './ConclusionCard';
import { StepCardView } from './StepCardView';
import type { StepRecord } from './model';

const mockCopy = jest.fn();
jest.mock('expo-clipboard', () => ({ setStringAsync: (...args: unknown[]) => mockCopy(...args) }));
jest.mock('expo-router', () => ({ useIsFocused: () => true, router: { push: jest.fn() } }));
jest.mock('@/auth/session', () => ({ useSignedIn: () => ({ tenant: { unit_system: 'imperial' } }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/Photo', () => ({ Photo: () => null }));
jest.mock('./VisitPhoto', () => ({ VisitPhoto: () => null }));
jest.mock('@/ui/haptics', () => ({ haptics: { tap: jest.fn(), press: jest.fn() } }));
jest.mock('react-native-reanimated', () => {
  const transition = { reduceMotion: () => transition, springify: () => transition, damping: () => transition, stiffness: () => transition };
  return { createAnimatedComponent: (component: unknown) => component, View: jest.requireActual('react-native').View,
    SlideInDown: transition, ReduceMotion: { System: 'system' }, useSharedValue: () => ({ set: jest.fn() }),
    useReducedMotion: () => true, useAnimatedStyle: () => ({}) };
});

const measurement: StoredStepCard = {
  seq: 2, step_number: 1, for_seq: 1, kind: 'test', title: 'Return air', instruction: 'Check the reading',
  expected: { unit: 'degF', value: 68, tolerance: 9 }, safety: [], hypotheses: [],
  unverified_claims: true, safety_added_by_server: false,
  citations: [
    { id: 'missing', source: 'page', verified: false, label: 'Unverified source', claim: 'Check the dial' },
    { id: 'real', source: 'page', verified: true, label: 'Service p.12', claim: 'Temperature range' },
    { id: 'repair', source: 'fix_record', verified: true, label: 'May repair', claim: 'Previous visit' },
  ],
};
const conclusion = { cause: 'Airflow restricted', action: 'Check the intake', confidence: 0.86 };
const card: StoredStepCard = { ...measurement, kind: 'conclude', title: 'Review', seq: 4, expected: null, conclusion };
const reading: StepRecord = {
  card: measurement, response: { kind: 'reading', seq: 3, quantity: { value: 81, unit: 'degF' } }, correctedBy: null, earlier: [],
};

beforeEach(() => { jest.clearAllMocks(); });

it('keeps confirmed manual and repair links usable separately from an unconfirmed source', async () => {
  await render(<StepCardView card={measurement} />);
  expect(screen.getByText('Check before you act')).toBeVisible();
  expect(screen.getByText('Check the dial')).toBeVisible();
  expect(screen.getByText('Source not confirmed')).toBeVisible();
  expect(screen.getAllByRole('button')).toHaveLength(2);
  await fireEvent.press(screen.getByRole('button', { name: 'Service p.12' }));
  await fireEvent.press(screen.getByRole('button', { name: 'May repair' }));
  expect(router.push).toHaveBeenNthCalledWith(1, { pathname: '/page/[id]', params: { id: 'real' } });
  expect(router.push).toHaveBeenNthCalledWith(2, { pathname: '/fix/[id]', params: { id: 'repair' } });
});

it('opens a confirmed source for the range even if the first reference was unconfirmed', async () => {
  await render(<ConclusionCard card={card} conclusion={conclusion} steps={[reading]} onEvidence={jest.fn()} onAlternative={jest.fn()} />);
  await fireEvent.press(screen.getByRole('button', { name: /Expected range/ }));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/page/[id]', params: { id: 'real' } });
});

it('opens the visit log when no reference for the reading was confirmed', async () => {
  const log = jest.fn();
  const step = { ...reading, card: { ...measurement, citations: measurement.citations.slice(0, 1) } };
  await render(<ConclusionCard card={card} conclusion={conclusion} steps={[step]} onEvidence={log} onAlternative={jest.fn()} />);
  await fireEvent.press(screen.getByRole('button', { name: /Expected range/ }));
  expect(router.push).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledTimes(1);
});

it('shows the latest corrected answer on the conclusion and opens its visit log', async () => {
  const log = jest.fn();
  const check: StepRecord = {
    card: { ...measurement, kind: 'ask', title: 'Is the return obstructed?', expected: null },
    response: { kind: 'answer', choice: 'Clear', seq: 5 },
    correctedBy: { kind: 'answer', choice: 'Obstructed', seq: 7 },
    earlier: [],
  };
  await render(<ConclusionCard card={card} conclusion={conclusion} steps={[reading, check]} onEvidence={log} onAlternative={jest.fn()} />);
  expect(screen.queryByText('Clear')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Your answer, Obstructed' }));
  expect(log).toHaveBeenCalledTimes(1);
  expect(router.push).not.toHaveBeenCalled();
});

it('lets a technician copy the exact part number separately from the description', async () => {
  mockCopy.mockResolvedValue(true);
  const parts = [
    { part_number: 'CAP-4505', description: 'Fan capacitor' },
    { part_number: '00-A 2/4', description: 'Bracket' },
  ];
  await render(<ConclusionCard card={card} conclusion={{ ...conclusion, parts }} steps={[]} onEvidence={jest.fn()} onAlternative={jest.fn()} />);
  await fireEvent.press(screen.getByText('Details'));
  const details = within(screen.getByTestId('suggested-repair'));
  expect(details.getByText('CAP-4505')).toHaveProp('selectable', true);
  expect(details.getByText('Fan capacitor')).toBeVisible();
  expect(mockCopy).not.toHaveBeenCalled();
  await fireEvent.press(details.getByRole('button', { name: 'Copy part number 00-A 2/4' }));
  expect(mockCopy).toHaveBeenNthCalledWith(1, '00-A 2/4', { android: { isSensitive: true } });
  expect(await details.findByText('Part number copied')).toBeVisible();
  await fireEvent.press(details.getByRole('button', { name: 'Copy part number CAP-4505' }));
  expect(mockCopy).toHaveBeenNthCalledWith(2, 'CAP-4505', { android: { isSensitive: true } });
  expect(details.getAllByText('Part number copied')).toHaveLength(1);
});

it('keeps the number selectable after a denied copy and lets the technician retry', async () => {
  mockCopy.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('Denied')).mockResolvedValueOnce(true);
  const parts = [{ part_number: 'CAP-4505', description: 'Fan capacitor' }];
  await render(<ConclusionCard card={card} conclusion={{ ...conclusion, parts }} steps={[]} onEvidence={jest.fn()} onAlternative={jest.fn()} />);
  await fireEvent.press(screen.getByText('Details'));
  const copy = screen.getByRole('button', { name: 'Copy part number CAP-4505' });
  for (let attempt = 0; attempt < 2; attempt++) {
    await fireEvent.press(copy);
    expect(await screen.findByText(/Couldn’t copy/)).toBeVisible();
    expect(screen.queryByText('Part number copied')).toBeNull();
    expect(screen.getByText('CAP-4505')).toHaveProp('selectable', true);
  }
  await fireEvent.press(copy);
  expect(await screen.findByText('Part number copied')).toBeVisible();
  expect(screen.queryByText(/Couldn’t copy/)).toBeNull();
});

it('keeps precautions and source warnings with the action in the details sheet', async () => {
  const proposal = { ...card, safety: ['Review the site restrictions'] };
  await render(<ConclusionCard card={proposal} conclusion={conclusion} steps={[]} onEvidence={jest.fn()} onAlternative={jest.fn()} />);
  await fireEvent.press(screen.getByText('Details'));
  const details = within(screen.getByTestId('suggested-repair'));
  expect(details.getByText('Review the site restrictions')).toBeVisible();
  expect(details.getByText('Check before you act')).toBeVisible();
  expect(details.getByText(conclusion.action)).toBeVisible();
  expect(details.getByRole('button', { name: 'Service p.12' })).toBeVisible();
  await fireEvent.press(details.getByRole('button', { name: 'Close sheet' }));
  expect(screen.queryByTestId('suggested-repair')).toBeNull();
});
