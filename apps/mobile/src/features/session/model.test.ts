import type { SessionEvent } from '@/api/schemas';

import { visitPreview, answersCurrentCard, isVisitObservation, deriveSession, storedCard, leadingHypothesis } from './model';
import { checkReading, compareToExpected, compatibleUnits, pressKey } from './units';

let seq = 0;
function event(kind: SessionEvent['kind'], payload: Record<string, unknown>, actor: SessionEvent['actor'] = 'tech'): SessionEvent {
  seq++;
  return { id: `e${seq}`, seq, actor, kind, payload: { v: 1, ...payload }, created_at: '2026-12-11T10:00:00Z' };
}

const testCard = {
  kind: 'test',
  title: 'Measure control voltage',
  instruction: 'Measure across C and R at the contactor coil.',
  expected: { value: 24, unit: 'VAC', tolerance: 3 },
  safety: ['Lock out the disconnect before touching high-voltage terminals.'],
  citations: [{ source: 'page', id: 'p1', claim: '24 VAC control', verified: true, label: 'Service p.12' }],
  hypotheses: [
    { cause: 'Failed transformer', likelihood: 0.3 },
    { cause: 'Pitted contactor', likelihood: 0.45 },
  ],
};

function card(forSeq: number, step: number, overrides: Record<string, unknown> = {}) {
  return event('step_card', { card: { ...testCard, ...overrides }, for_seq: forSeq, step_number: step, validation: { unverified_claims: false, evidence_reviewed: true } }, 'brain');
}

beforeEach(() => {
  seq = 0;
});

describe('deriveSession', () => {
  it('is pending after the symptom until the first card arrives', () => {
    const symptom = event('symptom', { text: 'No cooling', source: 'typed', photo_keys: [] });
    expect(deriveSession([symptom])).toMatchObject({ position: 'pending', symptom: 'No cooling', awaiting: null });
    const view = deriveSession([symptom, card(1, 1)]);
    expect(view.position).toBe('card');
    expect(view.awaiting).toMatchObject({ seq: 2, step_number: 1, kind: 'test', unverified_claims: false });
  });

  it('records the answer to each card and waits for the next one', () => {
    const events = [event('symptom', { text: 'x' }), card(1, 1)];
    events.push(event('reading', { for_card_seq: 2, quantity: { value: 0, unit: 'VAC' }, confirmed_out_of_range: false }));
    const view = deriveSession(events);
    expect(view.position).toBe('pending');
    expect(view.steps[0]!.response).toEqual({ kind: 'reading', seq: 3, quantity: { value: 0, unit: 'VAC' } });
    expect(view.lastAnswer).toEqual({ seq: 3, cardSeq: 2, kind: 'reading', target: { corrects_seq: 3, expected_result_id: 'e3' } });
  });

  it('distinguishes an unsent answer from a submitted answer with a later local note', () => {
    const start = [event('symptom', { text: 'No cooling' }), card(1, 1)];
    const answer = event('reading', { for_card_seq: 2, quantity: { value: 24, unit: 'VAC' } });
    const local = deriveSession([...start, { ...answer, seq: 2.5 }]);
    expect(local).toMatchObject({ pending: true, waitingToSend: true });
    expect(visitPreview(local, true)).toMatchObject({ title: 'Saved on this phone' });
    const sent = deriveSession([...start, answer, { ...event('note', { text: 'Gate locked' }), seq: 3.5 }]);
    expect(sent).toMatchObject({ pending: true, waitingToSend: false });
    expect(visitPreview(sent, true)).toMatchObject({ title: 'Waiting for the next step' });
  });

  it('shows the error and becomes pending again when resumed', () => {
    const events = [event('symptom', { text: 'x' }), event('error', { code: 'brain_unavailable', message: 'down' }, 'system')];
    expect(deriveSession(events)).toMatchObject({ position: 'unavailable', lastError: { code: 'brain_unavailable' } });
    events.push(event('resumed', {}));
    expect(deriveSession(events)).toMatchObject({ position: 'pending', lastError: null });
  });

  it('concludes on a conclude card and reopens on rejection', () => {
    const symptom = event('symptom', { text: 'x' });
    const conclude = card(1, 1, { kind: 'conclude', conclusion: { cause: 'Pitted contactor', confidence: 0.8, action: 'Replace contactor' } });
    const events = [symptom, conclude];
    expect(deriveSession(events)).toMatchObject({ position: 'concluded', conclusion: { cause: 'Pitted contactor', cardSeq: 2 } });
    events.push(event('conclusion_rejected', { card_seq: 2, reason: 'Contactor is new' }));
    expect(deriveSession(events)).toMatchObject({ position: 'pending', conclusion: null, status: 'active' });
  });

  it('marks a corrected answer and asks for a new card', () => {
    const events = [event('symptom', { text: 'x' }), card(1, 1)];
    events.push(event('reading', { for_card_seq: 2, quantity: { value: 2, unit: 'VAC' } }));
    events.push(card(3, 2, { kind: 'ask', title: 'Is the fan running?', expected: null, choices: ['Yes', 'No'] }));
    events.push(event('correction', { corrects_seq: 3, replacement: { v: 1, for_card_seq: 2, quantity: { value: 24, unit: 'VAC' } } }));
    const view = deriveSession(events);
    expect(view.steps[0]!.correctedBy).toMatchObject({ kind: 'reading', quantity: { value: 24 } });
    expect(view.position).toBe('pending');
  });

  it.each(['ask', 'inspect'])('offers a typed response only for a voice answer still waiting on the current %s step', kind => {
    const events = [event('symptom', { text: 'x' }), card(1, 1, { kind, expected: null })];
    events.push(event('audio', { key: 'note', duration_ms: 1800 }));
    expect(deriveSession(events).awaitingTranscript).toBe(false);
    events.push(event('audio', { key: 'reply', duration_ms: 2300, for_card_seq: 2 }));
    expect(deriveSession(events)).toMatchObject({ position: 'card', awaitingTranscript: true });
    expect(deriveSession(events, 'abandoned').awaitingTranscript).toBe(false);

    // The technician typed before the transcript arrived.
    events.push(event('answer', { for_card_seq: 2, text: 'Clear' }));
    expect(deriveSession(events).awaitingTranscript).toBe(false);
    events.push(card(5, 2, { kind, expected: null }));
    expect(deriveSession(events).awaitingTranscript).toBe(false);
    events.push(event('transcript', { audio_seq: 4, text: 'Yes' }, 'system'));
    expect(deriveSession(events)).toMatchObject({ awaitingTranscript: false, awaiting: { seq: 6 } });
  });

  it('treats a transcript for the awaited ask card as its answer', () => {
    const events = [event('symptom', { text: 'x' }), card(1, 1, { kind: 'ask', expected: null })];
    events.push(event('audio', { key: 'k', duration_ms: 1000, for_card_seq: 2 }));
    expect(deriveSession(events)).toMatchObject({ position: 'card', awaitingTranscript: true });
    events.push(event('transcript', { audio_seq: 3, text: 'Fan is stopped', confidence: 0.9, provider: 'x' }, 'system'));
    const view = deriveSession(events);
    expect(view.position).toBe('pending');
    expect(view.awaitingTranscript).toBe(false);
    expect(view.steps[0]!.response).toEqual({ kind: 'voice', seq: 4, text: 'Fan is stopped' });
  });

  it('ignores superseded cards and follows the server for closed sessions', () => {
    const events = [event('symptom', { text: 'x' }), event('superseded_card', { card: testCard, for_seq: 1, step_number: 1 }, 'brain')];
    expect(deriveSession(events).card).toBeNull();
    expect(deriveSession(events, 'closed').position).toBe('closed');
  });

  it('names the leading hypothesis', () => {
    expect(leadingHypothesis(testCard.hypotheses)).toEqual({ cause: 'Pitted contactor', likelihood: 0.45 });
  });
});

describe('reading pad', () => {
  it('builds numbers key by key', () => {
    const typed = ['2', '4', '.', '.', '6', 'sign'].reduce(pressKey, '');
    expect(typed).toBe('-24.6');
    expect(['0', '7'].reduce(pressKey, '')).toBe('7');
    expect(['.', '5'].reduce(pressKey, '')).toBe('0.5');
    expect(pressKey('24', 'back')).toBe('2');
  });

  it('checks readings against the server limits', () => {
    expect(checkReading('', 'VAC')).toEqual({ kind: 'empty' });
    expect(checkReading('24.6', 'VAC')).toEqual({ kind: 'ok' });
    expect(checkReading('700', 'VAC')).toEqual({ kind: 'unusual', range: [0, 660] });
    expect(checkReading('-5', 'VAC')).toEqual({ kind: 'impossible', range: [0, 15000] });
  });

  it('offers only convertible units and compares with the expected range', () => {
    expect(compatibleUnits('psig')).toEqual(['psig', 'kPa']);
    expect(compatibleUnits('A')).toEqual(['A']);
    const expected = { value: 24, unit: 'VAC' as const, tolerance: 3 };
    expect(compareToExpected(20, 'VAC', expected)).toBe('below');
    expect(compareToExpected(25, 'VAC', expected)).toBe('within');
    expect(compareToExpected(25, 'VDC', expected)).toBeNull();
  });
});

it('saves a voice note locally without waiting for transcription and keeps spoken answers tied to the step', () => {
  const note = { id: 'clip', kind: 'audio', payload: { v: 1, key: 'recording', duration_ms: 3120 } } as const;
  const answer = { ...note, payload: { ...note.payload, for_card_seq: 3 } };
  expect(isVisitObservation(note)).toBe(true);
  expect(isVisitObservation(answer)).toBe(false);
  expect(answersCurrentCard(answer, { seq: 3, kind: 'ask' })).toBe(true);
  expect(answersCurrentCard(note, { seq: 3, kind: 'test' })).toBe(false);
});

it('only waits for a new card when the submitted event can advance the current step', () => {
  const current = { seq: 2, kind: 'test' as const };
  const photo = { id: 'photo', kind: 'photo' as const, payload: { v: 1 as const, key: 'stored', for_card_seq: 2 } };
  const feedback = { id: 'feedback', kind: 'feedback' as const, payload: { v: 1 as const, for_card_seq: 2, reason: 'other' as const } };
  expect(answersCurrentCard(photo, current)).toBe(false);
  expect(answersCurrentCard(photo, { ...current, kind: 'inspect' })).toBe(true);
  expect(answersCurrentCard({ ...feedback, payload: { ...feedback.payload, request_alternative: false } }, current)).toBe(false);
  expect(answersCurrentCard({ ...feedback, payload: { ...feedback.payload, request_alternative: true } }, current)).toBe(true);
});

describe('a technician revisiting an answer', () => {
  it('keeps the original server sequence through repeated corrections', () => {
    const events = [event('symptom', { text: 'x' }), card(1, 1), event('reading', { for_card_seq: 2, quantity: { value: 2, unit: 'VAC' } })];
    for (const value of [21, 24]) {
      events.push(event('correction', { corrects_seq: 3, replacement: { v: 1, for_card_seq: 2, quantity: { value, unit: 'VAC' } } }));
      const view = deriveSession(events);
      expect(view.lastAnswer).toMatchObject({
        seq: 3, cardSeq: 2, target: { corrects_seq: 3, expected_result_id: events.at(-1)?.id },
      });
      expect(view.steps[0]?.correctedBy).toMatchObject({ quantity: { value } });
    }
    const step = deriveSession(events).steps[0]!;
    expect(step.earlier).toMatchObject([{ quantity: { value: 2 } }, { quantity: { value: 21 } }]);
  });

  it('does not redisplay a rejected conclusion after generation fails', () => {
    const events = [event('symptom', { text: 'x' }), card(1, 1, { kind: 'conclude', conclusion: { cause: 'Failure', action: 'Inspect', confidence: 0.8 } }),
      event('conclusion_rejected', { card_seq: 2, reason: 'Different cause' }), event('error', { code: 'brain_unavailable' }, 'system')];
    expect(deriveSession(events)).toMatchObject({ position: 'unavailable', awaiting: null, conclusion: null });
    events.push(card(3, 2));
    expect(deriveSession(events)).toMatchObject({ position: 'card', lastError: null });
  });
});

it('only marks the current proposal accepted, even across a correction and a second proposal', () => {
  const proposal = { kind: 'conclude', conclusion: { cause: 'Contactor', confidence: 0.8, action: 'Replace' } };
  const events = [event('symptom', { text: 'x' }), card(1, 1), event('reading', { for_card_seq: 2, quantity: { value: 2, unit: 'VAC' } }),
    card(3, 2, proposal), event('conclusion_accepted', { card_seq: 4 })];
  expect(deriveSession(events).accepted).toBe(true);
  events.push(event('correction', { corrects_seq: 3, replacement: { v: 1, for_card_seq: 2, quantity: { value: 24, unit: 'VAC' } } }));
  expect(deriveSession(events).accepted).toBe(false);
  events.push(card(6, 3, proposal));
  expect(deriveSession(events).accepted).toBe(false);
  events.push(event('conclusion_rejected', { card_seq: 4, reason: 'Old decision' }));
  expect(deriveSession(events).conclusion?.cardSeq).toBe(7);
  events.push(event('conclusion_accepted', { card_seq: 7 }));
  expect(deriveSession(events).accepted).toBe(true);
});

it('does not repeat a completed test on Day while the next step is pending, refused or unavailable', () => {
  const events = [event('symptom', { text: 'No cooling' }), card(1, 1)];
  expect(visitPreview(deriveSession(events), true)).toMatchObject({ card: { seq: 2 }, title: testCard.title });
  events.push(event('reading', { for_card_seq: 2, quantity: { value: 24, unit: 'VAC' } }));
  expect(visitPreview(deriveSession(events), false)).toMatchObject({ card: null, title: 'Waiting for a connection' });
  expect(visitPreview(deriveSession(events), true)).toMatchObject({ card: null, title: 'Waiting for the next step' });
  events.push(event('error', { code: 'unavailable' }, 'system'));
  expect(visitPreview(deriveSession(events), true)).toMatchObject({ card: null, title: 'Next step unavailable' });
  expect(visitPreview(deriveSession(events, 'closed'), true)).toMatchObject({ card: null, title: 'Visit ended' });
});

it('keeps the originating event for a photo answer without exposing the storage key in the step', () => {
  const issue = event('symptom', { text: 'Noise' });
  const inspection = card(1, 1, { kind: 'inspect' });
  const shot = event('photo', { key: 'private/unit', for_card_seq: inspection.seq });
  const result = deriveSession([issue, inspection, shot]);
  expect(result.steps[0]?.response).toEqual({ kind: 'photo', seq: shot.seq, eventId: shot.id });
});

it('withholds a cached card with conflicting source status', () => {
  const c = card(1, 1, { citations: [{ source: 'page', id: 'p1', claim: 'Bad excerpt', verified: false }] });
  expect(storedCard(c)).toMatchObject({ escalation: true, citations: [] });
});

it.each([{}, { unverified_claims: true }, { escalation: true }])('hides unreviewed directions from saved visits, including the log %j', validation => {
  const symptom = event('symptom', { text: 'No cooling' });
  const earlier = card(1, 1, {
    kind: 'conclude', title: 'Replace display', instruction: 'Fit the display.',
    hypotheses: [{ cause: 'Display failure', likelihood: 0.98 }],
    conclusion: { cause: 'Display failure', action: 'Fit new display', confidence: 0.98 },
  });
  const blocked = { ...earlier, payload: { ...earlier.payload, validation } };
  const view = deriveSession([symptom, blocked]);
  expect(view.conclusion).toBeNull();
  expect(view.awaiting?.escalation).toBe(true);
  expect(visitPreview(view, false)).toMatchObject({ detail: view.awaiting?.instruction, action: 'View visit' });
  expect(view.hypotheses).toEqual([]);
  expect(JSON.stringify(view)).not.toMatch(/display|0\.98/i);
});

it('preserves the safety stop separately from a request for better evidence', () => {
  const step = card(1, 1, { kind: 'ask', safety: ['Stop the check'], choices: ['Escalate to lead', 'Continue'] });
  const held = { ...step, payload: { ...step.payload, validation: { escalation: true } } };
  expect(visitPreview(deriveSession([held]), true)).toMatchObject({ detail: expect.stringMatching(/ask a lead/), action: 'View visit' });
  expect(storedCard({ ...step, payload: { ...step.payload, validation: { escalation: true } } })).toMatchObject({
    escalation: true, unverified_claims: false, safety: ['Stop the check'], choices: [],
  });
});

it('withdraws an accepted proposal as soon as it is reported unsafe and keeps the prior evidence', () => {
  const events = [
    event('symptom', { text: 'Noise' }), card(1, 1), event('reading', { for_card_seq: 2, quantity: { value: 24, unit: 'VAC' } }),
    card(3, 2, { kind: 'conclude', title: 'Disputed cause', conclusion: { cause: 'Unreliable', confidence: 0.8, action: 'Bad advice' } }),
    event('conclusion_accepted', { card_seq: 4 }),
  ];
  expect(deriveSession(events).accepted).toBe(true);
  const report = event('feedback', { for_card_seq: 4, reason: 'unsafe_suggestion', request_alternative: false });
  const view = deriveSession([...events, report], 'concluded');
  expect(view).toMatchObject({ status: 'active', conclusion: null, accepted: false, pending: false });
  expect(view.steps[0]).toMatchObject({ card: { title: testCard.title }, response: { kind: 'reading' } });
  expect(visitPreview(view, false)).toMatchObject({ title: 'Safety concern reported', action: 'View visit' });
  expect(JSON.stringify(view)).not.toMatch(/Disputed cause|Bad advice/);
});

it('still requests another check for a missing tool', () => {
  const view = deriveSession([event('symptom', {}), card(1, 1), event('skip', { for_card_seq: 2, reason: 'no_tool' })]);
  expect(view).toMatchObject({ status: 'active', position: 'pending', awaiting: null });
});
