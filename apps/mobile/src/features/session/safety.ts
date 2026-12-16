import type { SessionEvent, StoredStepCard } from '@/api/schemas';
import { visitText } from '@/messages';

export function reportedStep({ kind, payload }: Pick<SessionEvent, 'kind' | 'payload'>): number | null {
  if ((kind === 'skip' && payload.reason === 'unsafe') ||
      (kind === 'feedback' && payload.reason === 'unsafe_suggestion')) {
    const target = payload.for_card_seq;
    if (typeof target === 'number' && target > 0 && Number.isSafeInteger(target)) return target;
  }
  return null;
}

// An offline report can arrive before its server stop, and an old phone
// can have a later check in its cache. Preserve IDs, never repeat either
// direction or show a proposal that relied on the disputed check.
export function stopFrom(events: SessionEvent[]): number {
  let first = Infinity;
  for (const event of events) {
    const target = reportedStep(event);
    if (target) first = Math.min(first, target);
    if (event.kind !== 'step_card') continue;
    const validation = event.payload.validation;
    if (validation && typeof validation === 'object' && 'technician_stopped' in validation && validation.technician_stopped === true) {
      first = Math.min(first, event.seq);
    }
  }
  return first;
}

export function safetyStop({ seq, step_number, for_seq }: StoredStepCard): StoredStepCard {
  return {
    seq, step_number, for_seq,
    kind: 'ask', escalation: true, technician_stopped: true, unverified_claims: false,
    title: visitText.safetyReport, instruction: visitText.safetyReportAdvice,
    safety: [visitText.avoidStep], safety_added_by_server: false,
    hypotheses: [], citations: [], choices: [], conclusion: null,
  };
}
