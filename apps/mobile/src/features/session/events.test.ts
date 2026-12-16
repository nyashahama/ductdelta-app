import type { SessionEvent, StoredStepCard } from '@/api/schemas';
import type { OutboxRow } from '@/offline/outbox';

import { cardEvent, errorEvent, mergeEvents, queuedEvents } from './events';
import { deriveSession, storedCard } from './model';

const sessionId = '0190a6e4-0000-7000-8000-00000000a001';
const at = '2026-12-11T09:00:00Z';

const card: StoredStepCard = {
  kind: 'test',
  title: 'Check control voltage',
  instruction: 'Measure across R and C at the contactor coil.',
  expected: { value: 24, unit: 'VAC', tolerance: 2 },
  safety: ['Disconnect power before touching the contactor.'],
  citations: [{ source: 'page', id: '0190a6e4-0000-7000-8000-00000000c001', claim: 'Coil is 24 VAC', verified: true, label: '48TC Service p.88' }],
  hypotheses: [{ cause: 'Failed transformer', likelihood: 0.45 }],
  conclusion: null,
  seq: 2,
  step_number: 1,
  for_seq: 1,
  unverified_claims: false, evidence_reviewed: true,
  safety_added_by_server: true,
  escalation: false,
};

const symptom: SessionEvent = { id: '0190a6e4-0000-7000-8000-00000000e001', seq: 1, actor: 'tech', kind: 'symptom', payload: { v: 1, text: 'No cooling' }, created_at: at };

function row(seq: number, path: string, body: Record<string, unknown>, status: OutboxRow['status'] = 'pending'): OutboxRow {
  return {
    seq,
    id: `0190a6e4-0000-7000-8000-0000000b00${seq}0`,
    resource_id: sessionId,
    method: 'POST',
    path,
    if_match: null,
    idempotency_key: null,
    body_json: JSON.stringify(body),
    status,
    attempts: 0,
    last_status_code: null,
    last_error: null,
    server_current: null,
    created_at: at,
  };
}

describe('stream frames as events', () => {
  it('turns a card frame back into the step_card event it came from', () => {
    expect(storedCard(cardEvent(card, at))).toEqual(card);
  });

  it('records a stream error so the screen can offer a retry', () => {
    const view = deriveSession([symptom, errorEvent(2, 'brain_unavailable', 'The assistant is unavailable.', at)]);
    expect(view.lastError).toEqual({ code: 'brain_unavailable', message: 'The assistant is unavailable.' });
    expect(view.pending).toBe(false);
  });
});

describe('mergeEvents', () => {
  it('keeps the server copy of an event and orders by seq', () => {
    const live = cardEvent(card, at);
    const server = { ...live, id: '0190a6e4-0000-7000-8000-00000000e002' };
    const merged = mergeEvents([server, symptom], [live]);
    expect(merged.map((e) => [e.seq, e.id])).toEqual([
      [1, symptom.id],
      [2, server.id],
    ]);
  });
});

describe('queuedEvents', () => {
  const answerId = '0190a6e4-0000-7000-8000-00000000e003';
  it('shows when the latest visit photo was saved even before it uploads', () => {
    const photo = row(1, `/v1/sessions/${sessionId}/events`, { id: answerId, kind: 'photo', payload: { v: 1 } });
    photo.created_at = '2026-12-16T04:06:03Z';
    const events = [symptom, cardEvent(card, at)];
    const visit = deriveSession([...events, ...queuedEvents([photo], sessionId, events)]);
    expect(visit.lastSavedAt).toBe(photo.created_at);
    expect(visit.awaiting?.title).toBe(card.title);
    expect(deriveSession(events).lastSavedAt).toBe(at);
  });
  const answer = row(1, `/v1/sessions/${sessionId}/events`, { id: answerId, kind: 'reading', payload: { v: 1, for_card_seq: 2, quantity: { value: 24.6, unit: 'VAC' }, confirmed_out_of_range: false } });

  it('places unsent answers after everything the server has', () => {
    const known = [symptom, cardEvent(card, at)];
    const queued = queuedEvents([answer], sessionId, known);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ id: answerId, kind: 'reading', actor: 'tech' });
    expect(queued[0]!.seq).toBeGreaterThan(2);
    expect(queued[0]!.seq).toBeLessThan(3);
    const view = deriveSession([...known, ...queued]);
    expect(view.awaiting).toBeNull();
    expect(view.pending).toBe(true);
    expect(view.steps[0]?.response).toMatchObject({ kind: 'reading', quantity: { value: 24.6, unit: 'VAC' } });
  });

  it('drops events the server already recorded, refused rows and other sessions', () => {
    const known = [symptom, cardEvent(card, at), { ...symptom, id: answerId, seq: 3, kind: 'reading' as const }];
    const other = row(2, '/v1/sessions/0190a6e4-0000-7000-8000-00000000a999/events', { id: '0190a6e4-0000-7000-8000-00000000e004', kind: 'note', payload: { v: 1, text: 'x' } });
    const refused = row(3, `/v1/sessions/${sessionId}/events`, { id: '0190a6e4-0000-7000-8000-00000000e005', kind: 'note', payload: { v: 1, text: 'y' } }, 'needs_attention');
    expect(queuedEvents([answer, other, refused], sessionId, known)).toEqual([]);
  });

  it('maps queued conclusion decisions and abandonment', () => {
    const rows = [
      row(1, `/v1/sessions/${sessionId}/conclusion`, { event_id: '0190a6e4-0000-7000-8000-00000000e006', decision: 'reject', reason: 'Already replaced' }),
      row(2, `/v1/sessions/${sessionId}/abandon`, { event_id: '0190a6e4-0000-7000-8000-00000000e007', reason: 'wrong_asset' }),
    ];
    expect(queuedEvents(rows, sessionId, [symptom]).map((e) => [e.kind, e.payload])).toEqual([
      ['conclusion_rejected', { v: 1, reason: 'Already replaced' }],
      ['abandoned', { v: 1, reason: 'wrong_asset' }],
    ]);
  });
});

it('ties a queued conclusion decision to the proposal the technician saw', () => {
  const pending = row(1, `/v1/sessions/${sessionId}/conclusion`, { event_id: 'decision', decision: 'accept', card_seq: 6 });
  const [decision] = queuedEvents([pending], sessionId, [symptom]);
  expect(decision?.payload).toEqual({ v: 1, card_seq: 6 });
});

it('preserves an unsent correction when a second device changes the sequence', () => {
  const response = { id: 'answer', kind: 'reading', payload: { v: 1, for_card_seq: 2, quantity: { value: 2, unit: 'VAC' } } };
  const pending = row(1, `/v1/sessions/${sessionId}/events`, response);
  const known = [symptom, cardEvent(card)];
  const local = deriveSession([...known, ...queuedEvents([pending], sessionId, known)]);
  expect(local.lastAnswer?.target).toEqual({ corrects_event_id: 'answer', expected_result_id: 'answer' });
  const change = row(2, pending.path, { id: 'change', kind: 'correction', payload: {
    v: 1, corrects_event_id: 'answer', expected_result_id: 'answer', replacement: { v: 1, for_card_seq: 2, quantity: { value: 24, unit: 'VAC' } },
  } });
  const edited = deriveSession([...known, ...queuedEvents([pending, change], sessionId, known)]);
  expect(edited.steps[0]?.correctedBy).toMatchObject({ quantity: { value: 24 } });
  expect(edited.lastAnswer?.target).toEqual({ corrects_event_id: 'answer', expected_result_id: 'change' });
  const received: SessionEvent[] = [...known, { ...symptom, kind: 'note', seq: 3, id: 'note' },
    { ...response, seq: 4, actor: 'tech', kind: 'reading', created_at: at }];
  const replayed = deriveSession([...received, ...queuedEvents([change], sessionId, received)]);
  expect(replayed.steps[0]?.correctedBy).toMatchObject({ quantity: { value: 24 } });
  expect(replayed.lastAnswer?.target).toEqual({ corrects_seq: 4, expected_result_id: 'change' });

  const updated: SessionEvent[] = [...received, {
    actor: 'tech', kind: 'correction', created_at: at, seq: 5, id: 'other',
    payload: { v: 1, corrects_seq: 4, replacement: { v: 1, for_card_seq: 2, quantity: { value: 42, unit: 'VAC' } } },
  }, cardEvent({ ...card, seq: 6, for_seq: 5 })];
  // A GET can arrive after reconnect but before the pending POST is refused.
  const refreshed = deriveSession([...updated, ...queuedEvents([change], sessionId, updated)]);
  expect(refreshed.steps[0]?.correctedBy).toMatchObject({ quantity: { value: 42 } });
  expect(refreshed.lastAnswer?.target).toEqual({ corrects_seq: 4, expected_result_id: 'other' });
  expect(refreshed.awaiting?.seq).toBe(6);
});

it.each(['pending', 'syncing', 'needs_attention'] as const)('halts locally on an unsafe skip while it is %s', status => {
  const known = [symptom, cardEvent(card, at)];
  const report = { id: 'hold', kind: 'skip', payload: { v: 1, reason: 'unsafe', for_card_seq: 2 } };
  const queued = queuedEvents([row(1, `/v1/sessions/${sessionId}/events`, report, status)], sessionId, known);
  const view = deriveSession([...known, ...queued]);
  expect(view).toMatchObject({ position: 'card', pending: false, hypotheses: [], awaiting: {
    title: 'Safety concern reported', escalation: true, unverified_claims: false, choices: [],
  } });
  expect(JSON.stringify(view)).not.toContain(card.instruction);
});

it('does not let a cached late recommendation override a safety report or a manual ending', () => {
  const known: SessionEvent[] = [symptom, cardEvent(card, at),
    { id: 'hold', seq: 3, actor: 'tech', kind: 'feedback', payload: { v: 1, reason: 'unsafe_suggestion', request_alternative: false, for_card_seq: 2 }, created_at: at },
    cardEvent({ ...card, seq: 4, for_seq: 3, step_number: 2, title: 'Repeat this check' }, at)];
  const view = deriveSession(known);
  expect(view).toMatchObject({ pending: false, accepted: false, hypotheses: [], awaiting: { seq: 4, title: 'Safety concern reported' } });
  expect(JSON.stringify(view)).not.toMatch(/Repeat this check|Measure across R/);
  expect(deriveSession(known, 'closed')).toMatchObject({ position: 'closed', awaiting: null });
});

it('preserves the fixed stop in a partial stream with no report in memory', () => {
  const stop = cardEvent({ ...card, kind: 'ask', escalation: true, technician_stopped: true, evidence_reviewed: false }, at);
  expect(deriveSession([symptom, stop]).awaiting).toMatchObject({ title: 'Safety concern reported', hypotheses: [], choices: [] });
});
