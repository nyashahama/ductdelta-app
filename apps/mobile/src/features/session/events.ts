/**
 * Everything the step screen knows becomes a session event, so one fold
 * (deriveSession) draws it: the server's log, frames from the stream, and
 * answers still waiting in the outbox.
 */
import type { EventKind, SessionEvent, StoredStepCard } from '@/api/schemas';
import { parseBody, type OutboxRow } from '@/offline/outbox';

import { reportedStep } from './safety';

/** The step_card event a stream `card` frame stands for. */
export function cardEvent(card: StoredStepCard, createdAt = new Date().toISOString()): SessionEvent {
  const { seq, step_number, for_seq, unverified_claims, evidence_reviewed, safety_added_by_server, escalation, technician_stopped, ...body } = card;
  return {
    id: `stream-${seq}`,
    seq,
    actor: 'brain',
    kind: 'step_card',
    payload: { v: 1, card: body, for_seq, step_number, validation: { unverified_claims, evidence_reviewed, safety_added_by_server, escalation: escalation ?? false, technician_stopped } },
    created_at: createdAt,
  };
}

export function errorEvent(seq: number, code: string, message: string, createdAt = new Date().toISOString()): SessionEvent {
  return { id: `stream-${seq}`, seq, actor: 'system', kind: 'error', payload: { v: 1, code, message }, created_at: createdAt };
}

/** Joins two event lists by seq; the first list (the server's) wins. */
export function mergeEvents(server: SessionEvent[], extra: SessionEvent[]): SessionEvent[] {
  const bySeq = new Map<number, SessionEvent>();
  for (const event of extra) {
    bySeq.set(event.seq, event);
  }
  for (const event of server) {
    bySeq.set(event.seq, event);
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function queued(row: OutboxRow, tail: string): { id: string; kind: EventKind; payload: SessionEvent['payload'] } | null {
  const body = parseBody(row);
  switch (tail) {
    case 'events':
      return typeof body.id === 'string' && typeof body.kind === 'string' && body.payload && typeof body.payload === 'object'
        ? { id: body.id, kind: body.kind as EventKind, payload: body.payload as SessionEvent['payload'] }
        : null;
    case 'conclusion':
      return typeof body.event_id === 'string'
        ? {
            id: body.event_id,
            kind: body.decision === 'accept' ? 'conclusion_accepted' : 'conclusion_rejected',
            payload: {
              v: 1,
              ...(typeof body.card_seq === 'number' ? { card_seq: body.card_seq } : {}),
              ...(body.reason ? { reason: body.reason } : {}),
            },
          }
        : null;
    case 'abandon':
      return typeof body.event_id === 'string'
        ? { id: body.event_id, kind: 'abandoned', payload: body.note ? { v: 1, reason: body.reason, note: body.note } : { v: 1, reason: body.reason } }
        : null;
    default:
      return null;
  }
}

/**
 * Session writes still in the outbox, as events placed just after the last
 * one the server has. Refused changes belong in Needs attention. A safety
 * concern must still suppress instructions while its save is unresolved.
 */
export function queuedEvents(rows: OutboxRow[], sessionId: string, known: SessionEvent[]): SessionEvent[] {
  const prefix = `/v1/sessions/${sessionId}/`;
  const ids = new Set(known.map((e) => e.id));
  const last = known.reduce((max, e) => Math.max(max, e.seq), 0);
  // Keep provisional ordinals strictly between two server events regardless of queue size.
  const out: SessionEvent[] = [];
  for (const row of rows) {
    if (row.method !== 'POST' || !row.path.startsWith(prefix)) {
      continue;
    }
    const event = queued(row, row.path.slice(prefix.length));
    if (!event || ids.has(event.id) || (row.status === 'needs_attention' && !reportedStep(event))) {
      continue;
    }
    out.push({ ...event, seq: last + (out.length + 1) / (rows.length + 1), actor: 'tech', created_at: row.created_at });
  }
  return out;
}
