import { AssetSchema, JobSchema, QuantitySchema, RepairConflictSchema } from '@/api/schemas';
import { sameUnit } from '@/features/assets/identification';
import { checkedRestoration } from '@/features/fix/fixRecord';
import { captureText, commonText, errorText, mutationText, repairText, syncText } from '@/messages';
import { localRefPrefix, parseBody, type OutboxRow } from '@/offline/outbox';
import { refusedCheck } from '@/offline/repairCheck';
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
  reading: commonText.reading,
  answer: commonText.answer,
  skip: commonText.skipStep,
  correction: commonText.correction,
  feedback: mutationText.feedback,
  note: commonText.note,
  photo: commonText.photo,
  resumed: commonText.resumeDiagnosis,
};

function recordingLength(ms: unknown) {
  if (typeof ms !== 'number' || !Number.isInteger(ms) || ms <= 0 || ms > 120_000) return null;
  if (ms < 1000) return mutationText.underOneSecond;
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return [minutes && errorText.minutes(minutes), remainder && errorText.seconds(remainder)].filter(Boolean).join(' ');
}

function eventLabel(body: Record<string, unknown>): MutationLabel {
  const kind = text(body.kind) ?? '';
  const payload = record(body.payload);
  let detail: string | null = null;
  if (kind === 'audio') {
    const title = payload.for_card_seq ? mutationText.voiceAnswer : commonText.voiceNote;
    return { title, detail: recordingLength(payload.duration_ms) };
  }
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
  return { title: Object.hasOwn(eventTitles, kind) ? eventTitles[kind]! : mutationText.step, detail };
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
    const reason = status === 'in_progress' ? mutationText.reopenedRepair : mutationText.alreadyClosed;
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
  return [order ? commonText.workOrder(order) : mutationText.updatedJob, fault].filter(Boolean).join(' · ');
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
        return { title: commonText.newJob, detail: text(body.reported_fault) };
      }
      if (action === 'cancel') {
        return { title: mutationText.cancelJob, detail: cancellationDetail(row) };
      }
      if (action === 'close') {
        return { title: commonText.fixRecord, detail: fixCause };
      }
      return { title: row.method === 'PATCH' && 'asset_id' in body ? mutationText.unitLink : commonText.jobDetails, detail: text(body.reported_fault) };
    case 'sites':
      return { title: commonText.newSite, detail: text(body.name) };
    case 'assets':
      return { title: mutationText.newUnit, detail: [text(body.manufacturer_text), text(body.model_text)].filter(Boolean).join(' ') || null };
    case 'sessions':
      if (!nested) {
        return { title: commonText.startDiagnosis, detail: text(body.symptom) };
      }
      switch (action) {
        case 'events':
          return eventLabel(body);
        case 'conclusion':
          return { title: body.decision === 'reject' ? mutationText.anotherCheck
            : body.decision === 'accept' ? mutationText.acceptDiagnosis : mutationText.decision, detail: text(body.reason) };
        case 'abandon':
          return { title: commonText.endDiagnosis, detail: reasonAndNote(body) };
        case 'close':
          return { title: commonText.fixRecord, detail: fixCause };
      }
      break;
  }
  return { title: mutationText.change, detail: null };
}

/** File access still requires an exact match with the attachment in the signed-in outbox. */
export function refusedPhoto(row: OutboxRow): 'visit' | 'step' | undefined {
  if (row.status !== 'needs_attention' || row.method !== 'POST' || !row.resource_id ||
      row.path !== `/v1/sessions/${row.resource_id}/events`) return;
  const body = parseBody(row);
  const payload = record(body.payload);
  const key = text(payload.key);
  if (body.id !== row.id || body.kind !== 'photo' || !key) return;
  const local = key.startsWith(localRefPrefix);
  const expired = row.last_status_code === 404 && row.last_error?.startsWith('upload_not_found:') && local;
  const refused = row.last_status_code === 409 && row.last_error?.startsWith('invalid_transition:') && !local;
  if (expired || refused) return payload.for_card_seq ? 'step' : 'visit';
}

/** Why the server refused it, and what that means for the technician. */
export function describeProblem(row: OutboxRow): string {
  if (row.last_status_code === 404 && row.last_error?.startsWith('upload_not_found:')) return errorText.uploadMissing;
  if (row.last_error?.startsWith('file_missing:')) {
    return mutationText.missingEvidence;
  }
  const photo = refusedPhoto(row);
  if (photo) return photo === 'visit' ? mutationText.visitPhotoHeld : mutationText.stepPhotoHeld;
  switch (row.last_status_code) {
    case 409:
    case 412:
      if (cancellationJob(row)) {
        return mutationText.changedCancellation;
      }
      if (row.path === '/v1/assets' && row.method === 'POST' && row.last_status_code === 409) {
        return serverCopy(row)
          ? mutationText.duplicateUnit
          : mutationText.unitRefused;
      }
      if (row.last_error?.startsWith('invalid_transition:') && row.path?.endsWith('/events') &&
          row.body_json && parseBody({ body_json: row.body_json }).kind === 'correction') {
        return mutationText.changedCorrection;
      }
      if (row.path?.endsWith('/abandon')) {
        return mutationText.endRefused;
      }
      if (row.path?.endsWith('/close')) {
        const conflict = repairConflict(row);
        if (conflict) return mutationText.compareReports(conflict.reason);
        return mutationText.reportRefused;
      }
      return mutationText.changedRecord;
    case 424:
      return mutationText.dependency;
    case 403:
      return mutationText.noPermission;
    case 404:
    case 410:
      return mutationText.removed;
  }
  return serverMessage(row.last_error) ?? mutationText.refused;
}

/** "version_mismatch: Someone else changed this record." → "Someone else changed this record." */
export function serverMessage(lastError: string | null): string | null {
  if (!lastError) {
    return null;
  }
  const message = lastError.replace(/^[a-z][a-z0-9_]*: /, '');
  return message.charAt(0).toUpperCase() + message.slice(1);
}

/** An older server refused standalone evidence on a proposed cause. Reuse
 * the same upload and ID. Never rebind a targeted answer to another check. */
export function canRetry(row: OutboxRow, attention: OutboxRow[] = []): boolean {
  if (refusedCheck(row)) return false;
  if (row.last_status_code === 409 && refusedPhoto(row) === 'visit') return true;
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
  const fields = { ...record(fix) };
  const result = fields.service_result;
  if (result === 'restored' || result === 'unverified') {
    const notes = typeof fields.notes === 'string' ? fields.notes : undefined;
    fields.service_result = result === 'restored' && !checkedRestoration({ service_result: result, notes })
      ? mutationText.needsReview : repairText.serviceResults[result];
  }
  return readableFields(Object.fromEntries(Object.entries(fields).map(([key, value]) => [labels[key] ?? key, value])), formatTime);
}

const metadata = new Set(['v', 'version', 'site_version', 'expected_fix_count', 'id', 'key', 'assigned_to', 'confirmed_by', 'reviewed_by', 'card_seq', 'for_card_seq', 'corrects_seq']);
const evidence: Record<string, string> = {
  nameplate_photo_key: commonText.nameplatePhoto, photo_key: commonText.photo, audio_key: mutationText.voiceRecording,
};
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * Flattens a change or the server's copy into labelled lines a lead can read
 * on site: identifiers, versions and blanks are left out, times formatted.
 */
export function readableFields(value: unknown, formatTime: (iso: string) => string): [string, string][] {
  const out: [string, string][] = [];
  const body = record(value);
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
        } else if (!path.length && name === 'kind' && (item === 'audio' || item === 'photo')) {
          const photo = record(body.payload).for_card_seq ? captureText.stepPhoto : captureText.visitPhoto;
          out.push([mutationText.evidence, item === 'audio' ? eventLabel(body).title : photo]);
        } else if (!path.length && name === 'duration_ms' && body.kind === 'audio') {
          const length = recordingLength(item);
          if (length) out.push([mutationText.length, length]);
        } else if (name === 'photo_keys' && Array.isArray(item)) {
          if (item.length) out.push([mutationText.photos, String(item.length)]);
        } else if (name.endsWith('_key')) {
          if (item && evidence[name]) out.push([mutationText.evidence, evidence[name]]);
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
