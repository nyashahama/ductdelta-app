import { QuantitySchema } from '@/api/schemas';
import { parseBody, type OutboxRow } from '@/offline/outbox';
import { quantityText } from '@/ui/format';

export type MutationLabel = { title: string; detail: string | null };

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

const eventTitles: Record<string, string> = {
  reading: 'Reading',
  answer: 'Answer',
  skip: 'Skipped step',
  correction: 'Correction',
  feedback: 'Feedback on a step',
  note: 'Note',
  photo: 'Photo',
  audio: 'Voice answer',
  resumed: 'Resumed diagnosis',
};

function eventLabel(body: Record<string, unknown>): MutationLabel {
  const kind = text(body.kind) ?? '';
  const payload = record(body.payload);
  let detail: string | null = null;
  if (kind === 'reading') {
    const quantity = QuantitySchema.safeParse(payload.quantity);
    detail = quantity.success ? quantityText(quantity.data) : null;
  } else if (kind === 'answer') {
    detail = text(payload.choice) ?? text(payload.text);
  } else if (kind === 'note') {
    detail = text(payload.text);
  } else if (kind === 'skip' || kind === 'feedback') {
    detail = text(payload.note);
  }
  return { title: eventTitles[kind] ?? 'Diagnosis step', detail };
}

/** What a queued change was, in the words the technician used. */
export function describeMutation(row: Pick<OutboxRow, 'method' | 'path' | 'body_json'>): MutationLabel {
  const body = parseBody(row);
  // /v1/<resource>[/<id>[/<action>]]
  const [, resource, id, action] = row.path.split('/').filter(Boolean);
  const nested = id !== undefined;
  const fixCause = text(record(body.fix_record).root_cause);
  switch (resource) {
    case 'jobs':
      if (!nested) {
        return { title: 'New job', detail: text(body.reported_fault) };
      }
      if (action === 'cancel') {
        return { title: 'Cancel a job', detail: null };
      }
      if (action === 'close') {
        return { title: 'Fix record', detail: fixCause };
      }
      return { title: row.method === 'PATCH' && 'asset_id' in body ? 'Unit for a job' : 'Job details', detail: text(body.reported_fault) };
    case 'sites':
      return { title: 'New site', detail: text(body.name) };
    case 'assets':
      return { title: 'New unit', detail: [text(body.manufacturer_text), text(body.model_text)].filter(Boolean).join(' ') || null };
    case 'sessions':
      if (!nested) {
        return { title: 'Started diagnosis', detail: text(body.symptom) };
      }
      switch (action) {
        case 'events':
          return eventLabel(body);
        case 'conclusion':
          return { title: body.decision === 'reject' ? 'Rejected conclusion' : 'Accepted conclusion', detail: text(body.reason) };
        case 'abandon':
          return { title: 'Ended diagnosis', detail: text(body.note) };
        case 'close':
          return { title: 'Fix record', detail: fixCause };
      }
      break;
  }
  return { title: 'Change', detail: null };
}

/** Why the server refused it, and what that means for the technician. */
export function describeProblem(row: Pick<OutboxRow, 'last_status_code' | 'last_error'>): string {
  switch (row.last_status_code) {
    case 409:
    case 412:
      return 'This was changed on the server after you saved yours. Show your lead the details, or drop yours.';
    case 424:
      return 'Waiting on an earlier change that needs attention. Fix that one first.';
    case 403:
      return 'You are no longer allowed to make this change. Ask your dispatcher.';
    case 404:
    case 410:
      return 'What this change was for no longer exists on the server.';
  }
  return row.last_error ?? 'The server could not accept this change.';
}
