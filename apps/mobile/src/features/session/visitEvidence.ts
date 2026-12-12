import type { SessionEvent } from '@/api/schemas';
import { abandonReasonLabels, feedbackReasonLabels } from '@/ui/format';

type Detail = { title: string; detail?: string; photo?: { kind: 'fault' | 'visit'; count: number } };
export type VisitEntry = Detail & { id: string; at: string; pending: boolean };

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function reason(labels: Record<string, string>, value: unknown, fallback: string) {
  return typeof value === 'string' && Object.hasOwn(labels, value) ? labels[value]! : fallback;
}

/** Observations outside the step answers. Never render private file keys. */
export function visitEvidence(events: readonly SessionEvent[]): VisitEntry[] {
  const transcripts = new Map<number, string>();
  for (const { kind, payload } of events) {
    if (kind !== 'transcript' || typeof payload.audio_seq !== 'number') continue;
    const spoken = text(payload.text);
    if (spoken) transcripts.set(payload.audio_seq, spoken);
  }

  function observation({ kind, seq, payload: p }: SessionEvent): Detail | undefined {
    const note = text(p.note);
    switch (kind) {
      case 'note': {
        const detail = text(p.text);
        if (detail) return { title: 'Note', detail };
        break;
      }
      case 'symptom': {
        const count = Array.isArray(p.photo_keys) && p.photo_keys.every(text) ? p.photo_keys.length : 0;
        if (count && count <= 10) return { title: count === 1 ? 'Fault photo' : `${count} fault photos`, photo: { kind: 'fault', count } };
        break;
      }
      case 'photo':
        if (!p.for_card_seq && text(p.key)) return { title: 'Visit photo', detail: text(p.caption), photo: { kind: 'visit', count: 1 } };
        break;
      case 'audio':
        if (!p.for_card_seq) return { title: 'Voice note', detail: transcripts.get(seq) };
        break;
      case 'feedback':
        return { title: reason(feedbackReasonLabels, p.reason, 'Step feedback'), detail: note };
      case 'skip':
        if (note) return { title: 'Why I skipped this step', detail: note };
        break;
      case 'conclusion_rejected':
        return { title: 'Requested another check', detail: text(p.reason) };
      case 'abandoned':
        return { title: reason(abandonReasonLabels, p.reason, 'Diagnosis ended'), detail: note };
    }
  }

  const entries: VisitEntry[] = [];
  for (const event of [...events].sort((a, b) => b.seq - a.seq)) {
    const entry = observation(event);
    // queuedEvents places the local events between integer server sequences.
    if (entry) entries.push({
      ...entry,
      id: event.id,
      at: event.client_created_at ?? event.created_at,
      pending: !Number.isInteger(event.seq),
    });
  }
  return entries;
}
