import type { SessionEvent, SessionStatus } from '@/api/schemas';
import { captureText, commonText, mutationText, statusText, visitText } from '@/messages';
import { abandonReasonLabels, feedbackReasonLabels } from '@/ui/format';

import type { StepRecord } from './model';

type Detail = { title: string; detail?: string; photo?: { kind: 'fault' | 'visit'; count: number } };
export type VisitEntry = Detail & { id: string; at: string; pending: boolean };

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function reason(labels: Record<string, string>, value: unknown, fallback: string) {
  return typeof value === 'string' && Object.hasOwn(labels, value) ? labels[value]! : fallback;
}

export function endReason(value: unknown) {
  return value === 'idle_timeout' ? visitText.expired : reason(abandonReasonLabels, value, '');
}

/** Observations outside the step answers. Never render private file keys. */
export function visitEvidence(
  events: readonly SessionEvent[],
  view: { status: SessionStatus; steps: readonly Pick<StepRecord, 'response'>[] },
): VisitEntry[] {
  const answered = new Set(view.steps.flatMap(({ response }) => response?.kind === 'voice' ? [response.seq] : []));
  const transcripts = new Map<number, { seq: number; text: string }>();
  for (const { kind, seq, payload } of events) {
    if (kind !== 'transcript' || typeof payload.audio_seq !== 'number') continue;
    const spoken = text(payload.text);
    if (spoken) transcripts.set(payload.audio_seq, { seq, text: spoken });
  }

  function observation({ kind, seq, payload: p }: SessionEvent): Detail | undefined {
    const note = text(p.note);
    switch (kind) {
      case 'note': {
        const detail = text(p.text);
        if (detail) return { title: commonText.note, detail };
        break;
      }
      case 'symptom': {
        const count = Array.isArray(p.photo_keys) && p.photo_keys.every(text) ? p.photo_keys.length : 0;
        if (count && count <= 10) return { title: count === 1 ? captureText.faultPhoto : captureText.faultPhotoCount(count), photo: { kind: 'fault', count } };
        break;
      }
      case 'photo':
        if (!p.for_card_seq && text(p.key)) return { title: captureText.visitPhoto, detail: text(p.caption), photo: { kind: 'visit', count: 1 } };
        break;
      case 'audio': {
        // A late transcript may have arrived after a typed answer. Only
        // omit it when that exact transcript already appears on the step.
        const transcript = transcripts.get(seq);
        if (transcript && answered.has(transcript.seq)) break;
        return {
          title: p.for_card_seq ? mutationText.voiceAnswer : commonText.voiceNote,
          detail: transcript?.text ?? (view.status === 'active' ? visitText.transcriptPending : visitText.transcriptUnavailable),
        };
      }
      case 'feedback':
        return { title: reason(feedbackReasonLabels, p.reason, visitText.feedback), detail: note };
      case 'skip':
        if (note) return { title: visitText.skipReason, detail: note };
        break;
      case 'conclusion_rejected':
        return { title: visitText.requestedCheck, detail: text(p.reason) };
      case 'abandoned':
        return { title: endReason(p.reason) || statusText.ended, detail: note };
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
