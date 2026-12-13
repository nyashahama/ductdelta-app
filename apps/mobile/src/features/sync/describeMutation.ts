import { AssetSchema, JobSchema, QuantitySchema, RepairConflictSchema } from '@/api/schemas';
import { sameUnit } from '@/features/assets/identification';
import { syncText } from '@/messages';
import { parseBody, type OutboxRow } from '@/offline/outbox';
import { abandonReasonLabels, feedbackReasonLabels, jobStatusLook, quantityText, skipReasonLabels } from '@/ui/format';

export type MutationLabel = { title: string; detail: string | null };

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function knownLabel(labels: Record<string, string>, value: unknown) {
  return typeof value === 'string' && Object.hasOwn(labels, value) ? labels[value] : undefined;
}

/** Translate only known selections. A rejection or cancellation reason can be the technician's own words. */
export function changeForDisplay(row: OutboxRow): Record<string, unknown> {
  const body = parseBody(row);
  if (row.path.endsWith('/abandon')) {
    return { ...body, reason: knownLabel(abandonReasonLabels, body.reason) };
  }
  if (row.path.endsWith('/events') && (body.kind === 'skip' || body.kind === 'feedback')) {
    const payload = record(body.payload);
    const labels = body.kind === 'skip' ? skipReasonLabels : feedbackReasonLabels;
    return { ...body, payload: { ...payload, reason: knownLabel(labels, payload.reason) } };
  }
  return body;
}

function reasonAndNote(payload: Record<string, unknown>) {
  return [text(payload.reason), text(payload.note)].filter(Boolean).join(' · ') || null;
}

const eventTitles: Record<string, string> = {
  reading: 'Reading',
  answer: 'Answer',
  skip: 'Skip step',
  correction: 'Correction',
  feedback: 'Feedback on a step',
  note: 'Note',
  photo: 'Photo',
  audio: 'Voice answer',
  resumed: 'Resume diagnosis',
};

function eventLabel(body: Record<string, unknown>): MutationLabel {
  const kind = text(body.kind) ?? '';
  const payload = record(body.payload);
  let detail: string | null = null;
  if (kind === 'audio' && !payload.for_card_seq) return { title: 'Voice note', detail };
  if (kind === 'reading') {
    const quantity = QuantitySchema.safeParse(payload.quantity);
    detail = quantity.success ? quantityText(quantity.data) : null;
  } else if (kind === 'correction') {
    const replacement = record(payload.replacement);
    const quantity = QuantitySchema.safeParse(replacement.quantity);
    detail = quantity.success ? quantityText(quantity.data) : text(replacement.text) ?? text(replacement.choice);
  } else if (kind === 'answer') {
    detail = text(payload.choice) ?? text(payload.text);
  } else if (kind === 'note') {
    detail = text(payload.text);
  } else if (kind === 'skip' || kind === 'feedback') {
    detail = reasonAndNote(payload);
  }
  return { title: Object.hasOwn(eventTitles, kind) ? eventTitles[kind]! : 'Diagnosis step', detail };
}

/** A conflict can only take the technician back to the job saved on this phone. */
export function cancellationJob(row: OutboxRow): string | null {
  return row.status === 'needs_attention' && row.method === 'POST' &&
    (row.last_status_code === 409 || row.last_status_code === 412) &&
    row.resource_id && row.path === `/v1/jobs/${row.resource_id}/cancel` ? row.resource_id : null;
}

export function repairConflict(row: OutboxRow) {
  if (row.status !== 'needs_attention' || row.last_status_code !== 409 || !row.server_current ||
      row.method !== 'POST' || row.path !== `/v1/jobs/${row.resource_id}/close`) return null;
  try {
    const parsed = RepairConflictSchema.safeParse(JSON.parse(row.server_current));
    const body = parseBody(row);
    if (!parsed.success || parsed.data.job_id !== row.resource_id || parsed.data.asset_id !== body.expected_asset_id) return null;
    const { status, confirmed_at, root_cause, action } = parsed.data;
    const reason = status === 'in_progress' ? 'This job was reopened after another repair.' : 'This job was already closed.';
    return { reason, confirmed: { confirmed_at, root_cause, action } };
  } catch {
    return null;
  }
}

// Conflicts may include a complete server record. Only show fields the
// technician can compare, and only when the record matches the request.
const existingUnit = AssetSchema.pick({
  manufacturer_text: true, model_text: true, serial: true, site_name: true, site_address: true,
  refrigerant: true, voltage: true, installed_on: true, nameplate_photo_key: true,
});
const changedJob = JobSchema.pick({
  id: true, reported_fault: true, status: true, external_ref: true, opened_at: true, closed_at: true,
}).partial({ status: true, opened_at: true });

export function serverCopy(row: OutboxRow): unknown {
  if (!row.server_current || row.status !== 'needs_attention' ||
      (row.last_status_code !== 409 && row.last_status_code !== 412)) return null;
  let current: unknown;
  try {
    current = JSON.parse(row.server_current);
  } catch {
    return null;
  }
  if (row.path === '/v1/assets' && row.method === 'POST' && row.last_status_code === 409) {
    const unit = existingUnit.safeParse(current);
    const body = parseBody(row);
    return unit.success && sameUnit(unit.data, text(body.manufacturer_text) ?? '', text(body.serial) ?? '')
      ? unit.data : null;
  }
  if (cancellationJob(row) || (row.method === 'PATCH' && row.path === `/v1/jobs/${row.resource_id}`)) {
    const job = changedJob.safeParse(current);
    if (job.success && row.resource_id && job.data.id === row.resource_id) return job.data;
  }
  return null;
}

function cancellationDetail(row: OutboxRow): string | null {
  const current = record(serverCopy(row));
  const order = text(current.external_ref);
  const fault = text(current.reported_fault);
  if (!order && !fault) return null;
  return [order ? `Work order ${order}` : 'Updated job', fault].filter(Boolean).join(' · ');
}

/** What a queued change was, in the words the technician used. */
export function describeMutation(row: OutboxRow): MutationLabel {
  const body = changeForDisplay(row);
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
        return { title: 'Cancel a job', detail: cancellationDetail(row) };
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
        return { title: 'Start diagnosis', detail: text(body.symptom) };
      }
      switch (action) {
        case 'events':
          return eventLabel(body);
        case 'conclusion':
          return { title: body.decision === 'reject' ? 'Request another check'
            : body.decision === 'accept' ? 'Accept diagnosis' : 'Diagnosis decision', detail: text(body.reason) };
        case 'abandon':
          return { title: 'End diagnosis', detail: reasonAndNote(body) };
        case 'close':
          return { title: 'Fix record', detail: fixCause };
      }
      break;
  }
  return { title: 'Change', detail: null };
}

/** Why the server refused it, and what that means for the technician. */
export function describeProblem(row: OutboxRow): string {
  if (row.last_error?.startsWith('file_missing:')) {
    return 'The photo or recording is missing from this phone. Add it again from the visit.';
  }
  switch (row.last_status_code) {
    case 409:
    case 412:
      if (cancellationJob(row)) {
        return 'The job changed before your cancellation arrived. Discard this request before cancelling again. The job stays unchanged.';
      }
      if (row.path === '/v1/assets' && row.method === 'POST' && row.last_status_code === 409) {
        return serverCopy(row)
          ? 'A unit with this manufacturer and serial number is already on file. Compare the details below. Copy any pending report before discarding changes, then choose the existing unit on the job.'
          : 'The server could not accept this unit. Check the manufacturer and serial number before trying again.';
      }
      if (row.last_error?.startsWith('invalid_transition:') && row.path?.endsWith('/events') &&
          row.body_json && parseBody({ body_json: row.body_json }).kind === 'correction') {
        return 'The diagnosis changed. Review the saved result before correcting it again. This edit stays on your phone until you discard it.';
      }
      if (row.path?.endsWith('/abandon')) {
        return 'The server couldn’t apply this request to end the diagnosis. Check the current visit before trying again.';
      }
      if (row.path?.endsWith('/close')) {
        const conflict = repairConflict(row);
        if (conflict) return `${conflict.reason} Compare the reports before discarding your copy.`;
        return 'The server couldn’t apply this report. Check the job and unit before recording the repair again. You can copy the report below.';
      }
      return 'This was changed on the server after you saved yours. Show your lead the details, or drop yours.';
    case 424:
      return 'Waiting on an earlier change that needs attention. Fix that one first.';
    case 403:
      return 'You are no longer allowed to make this change. Ask your dispatcher.';
    case 404:
    case 410:
      return 'What this change was for no longer exists on the server.';
  }
  return serverMessage(row.last_error) ?? 'The server could not accept this change.';
}

/** "version_mismatch: Someone else changed this record." → "Someone else changed this record." */
export function serverMessage(lastError: string | null): string | null {
  if (!lastError) {
    return null;
  }
  const message = lastError.replace(/^[a-z][a-z0-9_]*: /, '');
  return message.charAt(0).toUpperCase() + message.slice(1);
}

/** A conflict comes back the same way until someone settles it, so only other refusals retry. */
export function canRetry(row: OutboxRow, attention: OutboxRow[] = []): boolean {
  if ([409, 410, 412, 413].includes(row.last_status_code ?? 0)) return false;
  return row.last_status_code !== 424 || !attention.some(other => other.resource_id === row.resource_id && other.seq < row.seq);
}

export function reportFields(fix: unknown, formatTime: (iso: string) => string): [string, string][] {
  const labels: Record<string, string> = {
    action: 'work_completed',
    accepted_brain_conclusion: 'accepted_diagnosis',
    parts_used: 'part',
    notes: 'service_notes',
  };
  return readableFields(Object.fromEntries(Object.entries(record(fix)).map(([key, value]) => [labels[key] ?? key, value])), formatTime);
}

const metadata = new Set(['v', 'version', 'site_version', 'expected_fix_count', 'id', 'key', 'assigned_to', 'confirmed_by', 'reviewed_by', 'card_seq', 'for_card_seq', 'corrects_seq']);
const evidence: Record<string, string> = {
  nameplate_photo_key: 'Nameplate photo', photo_key: 'Photo', audio_key: 'Voice recording',
};
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * Flattens a change or the server's copy into labelled lines a lead can read
 * on site: identifiers, versions and blanks are left out, times formatted.
 */
export function readableFields(value: unknown, formatTime: (iso: string) => string): [string, string][] {
  const out: [string, string][] = [];
  const walk = (inner: unknown, path: string[]) => {
    if (inner === null || inner === undefined) {
      return;
    }
    const key = path.at(-1) ?? '';
    if (Array.isArray(inner)) {
      inner.forEach((item, index) => walk(item, [...path.slice(0, -1), `${key} ${index + 1}`.trim()]));
    } else if (typeof inner === 'object') {
      for (const [name, item] of Object.entries(inner as Record<string, unknown>)) {
        // Identify server fields by their name. A serial or a technician’s
        // note can legitimately look like a UUID or start with a date.
        if (metadata.has(name) || name.endsWith('_id') || name.endsWith('_ids')) continue;
        if (name === 'payload') {
          walk(item, path);
        } else if (name === 'photo_keys' && Array.isArray(item)) {
          if (item.length) out.push(['Photos', String(item.length)]);
        } else if (name.endsWith('_key')) {
          if (item && evidence[name]) out.push(['Evidence', evidence[name]]);
        } else if (name === 'quantity' && item && typeof item === 'object') {
          const reading = QuantitySchema.safeParse(item);
          if (reading.success) walk(quantityText(reading.data), [...path, 'reading']);
          else walk(item, [...path, name]);
        } else {
          walk(item, [...path, name]);
        }
      }
    } else if (inner !== '') {
      const label = path.map(part => knownLabel(syncText.fields, part) ?? part.replaceAll('_', ' ')).join(' › ');
      const time = key.endsWith('_at') && typeof inner === 'string' && instant.test(inner);
      const status = key === 'status' ? JobSchema.shape.status.safeParse(inner) : null;
      const value = typeof inner === 'boolean' ? (inner ? syncText.yes : syncText.no)
        : time ? formatTime(inner) : status?.success ? jobStatusLook(status.data).label : String(inner);
      out.push([label.charAt(0).toUpperCase() + label.slice(1), value]);
    }
  };
  walk(value, []);
  return out;
}
