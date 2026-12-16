import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';

import type { StoredStepCard } from '@/api/schemas';
import { color } from '@/ui';

import { ConclusionCard } from './ConclusionCard';
import { ProgressFeed } from './ProgressFeed';
import { StepAnswers } from './StepAnswers';
import { StepCardView } from './StepCardView';
import type { StepRecord } from './model';

const mockCopy = jest.fn();
jest.mock('expo-clipboard', () => ({ setStringAsync: (...args: unknown[]) => mockCopy(...args) }));
jest.mock('expo-router', () => ({ useIsFocused: () => true, useFocusEffect: jest.fn(), router: { push: jest.fn() } }));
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

it('announces the progress heading once while the next step is being written', async () => {
  await render(<ProgressFeed progress={[{ stage: 'writing', at: Date.now() }]} stream="connecting" waitingToSend={false}
    sendingVoice={false} online retrying={false} retryAllowedAt={null} lastAnswer={null} lastCard={null}
    detached={false} onStopWaiting={jest.fn()} onResume={jest.fn()} onSync={jest.fn()} onViewQueue={jest.fn()} onVisitLog={jest.fn()} />);
  expect(screen.getAllByText('Preparing your check')).toHaveLength(1);
  expect(screen.getByText('Writing the next step')).toBeVisible();
});

it('identifies the recording in flight instead of confirming a previous reading', async () => {
  const props = {
    progress: [], stream: 'idle' as const, waitingToSend: false, online: true, retrying: false, retryAllowedAt: null,
    lastAnswer: '81 °F', lastCard: measurement, detached: false, onStopWaiting: jest.fn(), onResume: jest.fn(),
    onSync: jest.fn(), onViewQueue: jest.fn(), onVisitLog: jest.fn(),
  };
  const rendered = await render(<ProgressFeed {...props} sendingVoice />);
  expect(screen.getByText('Sending voice answer')).toBeVisible();
  expect(screen.queryByText(/81 °F/)).toBeNull();
  expect(screen.queryByText('Waiting for the assistant')).toBeNull();
  await rendered.rerender(<ProgressFeed {...props} sendingVoice={false} />);
  expect(screen.getByText(/81 °F/)).toBeVisible();
});

it.each(['sending', 'offline', 'detached'])('opens the full answer in the log from the %s preview', async status => {
  const answer = 'Lights dim without warning. '.repeat(40).trim();
  const log = jest.fn();
  const resume = jest.fn();
  await render(<ProgressFeed progress={[]} stream={status === 'sending' ? 'connecting' : 'idle'} waitingToSend={status !== 'detached'} sendingVoice={false}
    online={status !== 'offline'} retrying={false} retryAllowedAt={null} detached={status === 'detached'}
    lastAnswer={answer} lastCard={null} onStopWaiting={jest.fn()} onSync={jest.fn()} onViewQueue={jest.fn()}
    onResume={resume} onVisitLog={log} />);
  await fireEvent.press(screen.getByRole('button', { name: /^You recorded: Lights dim/ }));
  expect(log).toHaveBeenCalledTimes(1);
  expect(resume).not.toHaveBeenCalled();
});

it.each(['ask', 'inspect'] as const)('offers one direct typed fallback on a recorded %s without losing other actions', async kind => {
  const step = { ...measurement, kind, expected: null, choices: kind === 'ask' ? ['Yes', 'No'] : [] };
  const onChoose = jest.fn();
  const onType = jest.fn();
  const onPhoto = jest.fn();
  const onCorrect = jest.fn();
  const show = (waiting: boolean) => (
    <StepAnswers card={step} awaitingTranscript={waiting} onType={onType} onChoose={onChoose} onPhoto={onPhoto}
      previous={{ kind: 'answer', seq: 1, text: 'The office is warm.' }} onCorrect={onCorrect} />
  );
  const rendered = await render(show(true));
  expect(screen.getByText(/No transcript yet/)).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Type answer' }));
  expect(onType).toHaveBeenCalledTimes(1);
  expect(onChoose).not.toHaveBeenCalled();
  expect(onPhoto).not.toHaveBeenCalled();
  expect(screen.getByText('You recorded: The office is warm.')).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Correct' }));
  expect(onCorrect).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('button', { name: kind === 'ask' ? 'Yes' : 'Take photo' }));
  if (kind === 'ask') expect(onChoose).toHaveBeenCalledWith('Yes');
  else expect(onPhoto).toHaveBeenCalledTimes(1);

  await rendered.rerender(show(false));
  expect(screen.queryByText(/No transcript yet/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Type answer' })).toBeNull();
});

it('keeps one text entry action on an open question with or without a recording', async () => {
  const props = { card: { ...measurement, kind: 'ask' as const, expected: null },
    onType: jest.fn(), onPhoto: jest.fn(), onCorrect: jest.fn(), onChoose: jest.fn() };
  const rendered = await render(<StepAnswers {...props} awaitingTranscript />);
  await fireEvent.press(screen.getByRole('button', { name: 'Type answer' }));
  await rendered.rerender(<StepAnswers {...props} awaitingTranscript={false} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Type answer' }));
  expect(props.onType).toHaveBeenCalledTimes(2);
});

it('keeps confirmed manual and repair links usable separately from an unconfirmed source', async () => {
  await render(<StepCardView card={measurement} />);
  expect(screen.getByText('Check before you act')).toBeVisible();
  expect(screen.queryByText('Check the dial')).toBeNull();
  expect(screen.getByText('Source not confirmed')).toBeVisible();
  expect(screen.getAllByRole('button')).toHaveLength(2);
  await fireEvent.press(screen.getByRole('button', { name: 'Service p.12' }));
  await fireEvent.press(screen.getByRole('button', { name: 'May repair' }));
  expect(router.push).toHaveBeenNthCalledWith(1, { pathname: '/page/[id]', params: { id: 'real' } });
  expect(router.push).toHaveBeenNthCalledWith(2, { pathname: '/fix/[id]', params: { id: 'repair' } });
});

it('never invents an answer from words in the name of a check', async () => {
  await render(<StepCardView card={{ ...measurement, kind: 'inspect', title: 'Read the filter display' }} />);
  expect(screen.queryByText('CHECK FILTER')).toBeNull();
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

it('gives every observation the same weight and saves only the selected answer', async () => {
  const choices = ['Spins freely', 'Stiff or seized', 'Could not check'];
  const onChoose = jest.fn();
  const question = { ...measurement, kind: 'ask' as const, choices, expected: null, unverified_claims: false };
  await render(<StepAnswers card={question} awaitingTranscript={false} onChoose={onChoose}
    onCorrect={jest.fn()} onType={jest.fn()} onPhoto={jest.fn()} />);
  for (const choice of choices) {
    const button = screen.getByRole('button', { name: choice });
    expect(button).toHaveStyle({ backgroundColor: color.action.secondaryBg });
    expect(button).not.toBeSelected();
  }
  await fireEvent.press(screen.getByRole('button', { name: choices[1] }));
  expect(onChoose).toHaveBeenCalledTimes(1);
  expect(onChoose).toHaveBeenCalledWith('Stiff or seized');
});

it('never treats a lead request as a diagnostic answer', async () => {
  const question = { ...measurement, kind: 'ask' as const, escalation: true, choices: ['Escalate to lead', 'Enter my own conclusion', 'Continue troubleshooting'] };
  await render(<StepAnswers card={question} awaitingTranscript={false} onChoose={jest.fn()}
    onCorrect={jest.fn()} onType={jest.fn()} onPhoto={jest.fn()} />);
  expect(screen.queryByRole('button', { name: 'Escalate to lead' })).toBeNull();
});

it('shows source details without a numerical confidence claim', async () => {
  await render(<ConclusionCard card={card} conclusion={conclusion} steps={[reading]} onEvidence={jest.fn()} onAlternative={jest.fn()} />);
  await fireEvent.press(screen.getByText('Details'));
  const details = within(screen.getByTestId('suggested-repair'));
  expect(details.queryByText(/86%|assistant confidence/i)).toBeNull();
  expect(details.getByText('Temperature range')).toBeVisible();
});

it('marks a halted check as paused, with no prompt to answer or open an unsupported source', async () => {
  await render(<StepCardView card={{ ...measurement, kind: 'ask', escalation: true, title: 'More evidence needed' }} />);
  const stopped = within(screen.getByTestId('step-card'));
  expect(stopped.queryByText(/QUESTION/)).toBeNull();
  expect(stopped.getByRole('header', { name: /PAUSED/ })).toBeVisible();
  expect(stopped.queryByRole('button')).toBeNull();
});
