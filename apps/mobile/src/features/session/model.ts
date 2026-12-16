/**
 * Folds a session's event log into what the step screen shows. Mirrors the
 * server reducer (design/12-events.md, "Session state") for the fields the
 * app needs, so a reopened session renders the same as a live one.
 */
import {
  StoredStepCardSchema,
  type Conclusion,
  type CorrectionTarget,
  type Hypothesis,
  type Position,
  type Quantity,
  type SessionEvent,
  type SessionStatus,
  type StepCard,
  type StoredStepCard,
  type TechEventInput,
} from '@/api/schemas';

import { commonText, jobText, syncText, visitText } from '@/messages';

import { safetyStop, stopFrom } from './safety';

export type Response =
  | { kind: 'reading'; seq: number; quantity: Quantity }
  | { kind: 'answer'; seq: number; choice?: string; text?: string }
  | { kind: 'skip'; seq: number; reason: string; note?: string }
  | { kind: 'photo'; seq: number; eventId: string }
  | { kind: 'voice'; seq: number; text: string | null };

export type StepRecord = {
  card: StoredStepCard;
  response: Response | null;
  correctedBy: Response | null;
  /** Replaced responses, in the order the technician recorded them. */
  earlier: Response[];
};

export type SessionView = {
  status: SessionStatus;
  position: Position;
  symptom: string | null;
  card: StoredStepCard | null;
  awaiting: StoredStepCard | null;
  pending: boolean;
  waitingToSend: boolean;
  awaitingTranscript: boolean;
  lastError: { code: string; message: string } | null;
  hypotheses: Hypothesis[];
  conclusion: (Conclusion & { cardSeq: number }) | null;
  accepted: boolean;
  steps: StepRecord[];
  lastAnswer: { seq: number; cardSeq: number; kind: 'reading' | 'answer'; target: CorrectionTarget } | null;
  lastSeq: number;
  lastSavedAt?: string;
};

type Payload = Record<string, unknown>;

function num(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function storedCard(event: SessionEvent): StoredStepCard | null {
  const p = event.payload as Payload;
  const card = p.card as StepCard | undefined;
  const validation = (p.validation ?? {}) as Payload;
  const parsed = StoredStepCardSchema.safeParse({
    ...card,
    seq: event.seq,
    step_number: p.step_number,
    for_seq: p.for_seq,
    evidence_reviewed: validation.evidence_reviewed === true,
    unverified_claims: validation.unverified_claims === true,
    safety_added_by_server: validation.safety_added_by_server === true,
    escalation: validation.escalation === true,
  });
  if (!parsed.success) return null;
  const saved = parsed.data;
  if (validation.technician_stopped === true) return safetyStop(saved);
  const supported = (saved.kind === 'ask' || saved.citations.length > 0) &&
    saved.citations.every(source => source.verified === true);
  if (saved.evidence_reviewed && !saved.escalation && !saved.unverified_claims && supported) return saved;
  // Older app versions stored the original wording on downgraded cards.
  // Keep sequence numbers so observations and corrections still reconcile.
  const stopped = saved.escalation && !saved.unverified_claims && saved.kind === 'ask';
  return {
    seq: saved.seq, step_number: saved.step_number, for_seq: saved.for_seq,
    kind: 'ask', escalation: true, unverified_claims: !stopped,
    title: stopped ? visitText.pausedCheck : visitText.unsupportedTitle,
    instruction: stopped ? visitText.stoppedAdvice : visitText.unsupportedHint,
    safety: stopped || (saved.escalation && saved.safety_added_by_server) ? saved.safety : [],
    safety_added_by_server: !!saved.escalation && saved.safety_added_by_server,
    hypotheses: [], citations: [], choices: [], conclusion: null,
  };
}

function response(event: SessionEvent): Response | null {
  const p = event.payload as Payload;
  switch (event.kind) {
    case 'reading': {
      const q = p.quantity as Quantity | undefined;
      return q ? { kind: 'reading', seq: event.seq, quantity: q } : null;
    }
    case 'answer':
      return { kind: 'answer', seq: event.seq, choice: str(p.choice), text: str(p.text) };
    case 'skip':
      return { kind: 'skip', seq: event.seq, reason: str(p.reason) ?? 'other', note: str(p.note) };
    default:
      return null;
  }
}

export function deriveSession(events: SessionEvent[], serverStatus?: SessionStatus): SessionView {
  const stoppedAt = stopFrom(events);
  let status: SessionStatus = 'active';
  let symptom: string | null = null;
  let awaiting: StoredStepCard | null = null;
  let latest: StoredStepCard | null = null;
  let hypotheses: Hypothesis[] = [];
  let conclusion: SessionView['conclusion'] = null;
  let lastError: SessionView['lastError'] = null;
  let lastTrigger = 0;
  let lastOutcome = 0;
  let spokenFor: number | null = null;
  let lastAnswer: SessionView['lastAnswer'] = null;
  const steps = new Map<number, StepRecord>();
  const bySeq = new Map<number, SessionEvent>();
  const answered = new Map<number, number>();
  const byId = new Map<string, number>();

  function target(seq: number, expectedResult: string): CorrectionTarget {
    // A provisional ordinal only orders events on this device.
    return Number.isSafeInteger(seq)
      ? { corrects_seq: seq, expected_result_id: expectedResult }
      : { corrects_event_id: bySeq.get(seq)!.id, expected_result_id: expectedResult };
  }

  const answer = (cardSeq: number, r: Response) => {
    const step = steps.get(cardSeq);
    if (step && !step.response) {
      step.response = r;
    }
    answered.set(r.seq, cardSeq);
  };

  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    bySeq.set(event.seq, event);
    byId.set(event.id, event.seq);
    const p = event.payload as Payload;
    switch (event.kind) {
      case 'symptom':
        symptom = str(p.text) ?? null;
        status = 'active';
        lastTrigger = event.seq;
        break;
      case 'step_card': {
        const stored = storedCard(event);
        if (!stored) {
          break;
        }
        const card = event.seq >= stoppedAt ? safetyStop(stored) : stored;
        latest = card;
        lastError = null;
        awaiting = card;
        hypotheses = card.hypotheses;
        steps.set(card.seq, { card, response: null, correctedBy: null, earlier: [] });
        if (card.kind === 'conclude' && card.conclusion) {
          conclusion = { ...card.conclusion, cardSeq: card.seq };
          status = 'concluded';
        }
        lastOutcome = event.seq;
        break;
      }
      case 'reading':
      case 'answer':
      case 'skip': {
        const r = response(event);
        const cardSeq = num(p.for_card_seq);
        if (r && cardSeq !== null) {
          answer(cardSeq, r);
          if (r.kind === 'reading' || r.kind === 'answer') {
            lastAnswer = { seq: event.seq, cardSeq, kind: r.kind, target: target(event.seq, event.id) };
          }
        }
        awaiting = null;
        lastTrigger = event.seq;
        break;
      }
      case 'photo': {
        const cardSeq = num(p.for_card_seq);
        if (awaiting && cardSeq === awaiting.seq && awaiting.kind === 'inspect') {
          answer(cardSeq, { kind: 'photo', seq: event.seq, eventId: event.id });
          awaiting = null;
          lastTrigger = event.seq;
        }
        break;
      }
      case 'audio':
        // Recording an answer leaves the step open until its transcript
        // arrives. A spoken note has no step and needs no fallback.
        if (awaiting && p.for_card_seq === awaiting.seq && (awaiting.kind === 'ask' || awaiting.kind === 'inspect')) {
          spokenFor = awaiting.seq;
        }
        break;
      case 'transcript': {
        const audio = bySeq.get(num(p.audio_seq) ?? -1);
        const cardSeq = audio ? num((audio.payload as Payload).for_card_seq) : null;
        if (awaiting && cardSeq === awaiting.seq && (awaiting.kind === 'ask' || awaiting.kind === 'inspect')) {
          answer(cardSeq, { kind: 'voice', seq: event.seq, text: str(p.text) ?? null });
          awaiting = null;
          lastTrigger = event.seq;
        }
        break;
      }
      case 'correction': {
        const corrects = typeof p.corrects_event_id === 'string' ? byId.get(p.corrects_event_id) ?? null : num(p.corrects_seq);
        const replacement = (p.replacement ?? {}) as Payload;
        const cardSeq = corrects !== null ? answered.get(corrects) : undefined;
        const step = cardSeq === undefined ? undefined : steps.get(cardSeq);
        const previous = step?.correctedBy ?? step?.response;
        // A refresh can expose a conflict before sync records the refusal.
        // The outbox still owns the edit. Keep showing the current check.
        if (typeof p.expected_result_id === 'string' && (!previous || bySeq.get(previous.seq)?.id !== p.expected_result_id)) {
          break;
        }
        if (cardSeq !== undefined && corrects !== null) {
          const kind = replacement.quantity ? 'reading' : 'answer';
          const r: Response =
            kind === 'reading'
              ? { kind: 'reading', seq: event.seq, quantity: replacement.quantity as Quantity }
              : { kind: 'answer', seq: event.seq, choice: str(replacement.choice), text: str(replacement.text) };
          if (step) {
            if (previous) step.earlier.push(previous);
            step.correctedBy = r;
          }
          // A further correction still targets the original reading or answer.
          lastAnswer = { seq: corrects, cardSeq, kind, target: target(corrects, event.id) };
        }
        awaiting = null;
        conclusion = null;
        status = 'active';
        lastTrigger = event.seq;
        break;
      }
      case 'feedback':
        if (p.request_alternative === true) {
          awaiting = null;
          conclusion = null;
          status = 'active';
          lastTrigger = event.seq;
        }
        break;
      case 'conclusion_rejected':
        if (p.card_seq !== undefined && p.card_seq !== conclusion?.cardSeq) break;
        awaiting = null;
        conclusion = null;
        status = 'active';
        lastTrigger = event.seq;
        break;
      case 'error':
        lastError = { code: str(p.code) ?? 'internal', message: str(p.message) ?? '' };
        lastOutcome = event.seq;
        break;
      case 'resumed':
        lastError = null;
        lastTrigger = event.seq;
        break;
      case 'abandoned':
        status = 'abandoned';
        break;
      default:
        break;
    }
  }

  if (Number.isFinite(stoppedAt)) {
    if (status !== 'abandoned') status = 'active';
    if (latest && !latest.technician_stopped) latest = safetyStop(latest);
    awaiting = latest;
    hypotheses = [];
    spokenFor = null;
    conclusion = null;
    lastError = null;
    lastTrigger = 0;
  }
  if (serverStatus === 'closed' || serverStatus === 'abandoned') {
    status = serverStatus;
  }
  const pending = status === 'active' && lastTrigger > lastOutcome;
  let position: Position;
  if (status === 'closed' || status === 'abandoned') {
    position = 'closed';
  } else if (status === 'concluded') {
    position = 'concluded';
  } else if (pending) {
    position = 'pending';
  } else if (awaiting) {
    position = 'card';
  } else {
    position = 'unavailable';
  }

  const lastEvent = events.reduce<SessionEvent | undefined>(
    (latest, next) => !latest || next.seq > latest.seq ? next : latest, undefined);
  return {
    status,
    position,
    symptom,
    card: latest,
    awaiting: position === 'card' || position === 'concluded' ? awaiting : null,
    pending,
    // Only the event that advances the check matters. A local note can
    // follow an answer the server has already acknowledged.
    waitingToSend: pending && !Number.isInteger(lastTrigger),
    awaitingTranscript: position === 'card' && spokenFor === awaiting?.seq,
    lastError,
    hypotheses,
    conclusion,
    accepted: status === 'concluded' && !!conclusion && events.some((e) =>
      e.kind === 'conclusion_accepted' && e.payload.card_seq === conclusion?.cardSeq),
    steps: [...steps.values()].sort((a, b) => a.card.seq - b.card.seq),
    lastAnswer,
    lastSeq: lastEvent?.seq ?? 0,
    lastSavedAt: lastEvent?.created_at,
  };
}

/** Rank possible causes without displaying model scores. */
export function leadingHypothesis(hypotheses: Hypothesis[]): Hypothesis | null {
  return [...hypotheses].sort((a, b) => b.likelihood - a.likelihood)[0] ?? null;
}

// Extra observations can release the form as soon as the outbox has
// saved them. A direct answer still waits for the server's next step.
export function isVisitObservation(event: TechEventInput): boolean {
  return event.kind === 'note' ||
    ((event.kind === 'photo' || event.kind === 'audio') && !event.payload.for_card_seq) ||
    (event.kind === 'feedback' && !event.payload.request_alternative);
}

/** Whether submitting this event puts the active card into the next-step wait state. */
export function answersCurrentCard(event: TechEventInput, card: Pick<StoredStepCard, 'seq' | 'kind'>): boolean {
  if (!('for_card_seq' in event.payload) || event.payload.for_card_seq !== card.seq) {
    return false;
  }
  switch (event.kind) {
    case 'photo':
      return card.kind === 'inspect';
    case 'audio':
      return card.kind === 'ask' || card.kind === 'inspect';
    case 'feedback':
      return event.payload.request_alternative;
    default:
      return event.kind === 'reading' || event.kind === 'answer' || event.kind === 'skip';
  }
}

/** Day can preview only the card that is still awaiting the technician. */
export function visitPreview(view: SessionView, online: boolean) {
  if (view.position === 'closed') {
    return { card: null, title: visitText.endedLabel, detail: visitText.latestJob, action: commonText.viewJob };
  }
  if (view.position === 'concluded' && view.conclusion) {
    return { card: view.awaiting, title: view.conclusion.cause,
      detail: visitText.reviewPrompt, action: view.accepted ? commonText.reviewRepair : commonText.reviewConclusion };
  }
  if (view.position === 'card' && view.awaiting) {
    if (view.awaiting.escalation) {
      return { card: view.awaiting, title: view.awaiting.title, detail: view.awaiting.instruction, action: commonText.viewVisit };
    }
    return { card: view.awaiting, title: view.awaiting.title, detail: visitText.openStep, action: jobText.continueVisit };
  }
  if (view.waitingToSend) {
    return { card: null, title: syncText.savedOnPhone, detail: visitText.queuedNext, action: commonText.viewVisit };
  }
  if (view.pending) {
    return online
      ? { card: null, title: visitText.waitingStep, detail: visitText.addWhileWaiting, action: visitText.checkProgress }
      : { card: null, title: commonText.waitingConnection, detail: visitText.offlineStep, action: commonText.viewVisit };
  }
  return { card: null, title: visitText.nextUnavailable, detail: visitText.tryNext, action: commonText.viewVisit };
}
