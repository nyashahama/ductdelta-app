import { FixRecordSchema, type FixRecord, type FixRecordInput, type User } from '@/api/schemas';
import { commonText, repairText } from '@/messages';

import { checkVerification, emptyFix, rowKey, splitVerification, toFixInput, type FixForm } from './fixForm';

export type EditAccess = Pick<FixRecord, 'confirmed_by' | 'reviewed_at' | 'editable_until'>;
export type FixPatch = Pick<FixRecordInput, 'root_cause' | 'action' | 'notes' | 'fault_codes' | 'parts_used' | 'refrigerant' | 'service_result'>;

export function serviceEvidence(notes: string) {
  const reading = /^Repair check \(step .+\): .+ before, .+ after\.(?=\n|$)/.exec(notes)?.[0];
  return { reading, ...splitVerification(reading ? notes.slice(reading.length + 1) : notes) };
}

export function checkedRestoration(fix: Pick<FixRecord, 'service_result' | 'notes'>): boolean {
  if (fix.service_result !== 'restored') return false;
  const { reading, verification } = serviceEvidence(fix.notes ?? '');
  return !checkVerification({ service_result: 'restored', verification }, !!reading);
}

// A cached report can contain the summary returned by an older server.
// Strip only the generated result line. The technician's notes stay intact.
export function serviceSummary(fix: Pick<FixRecord, 'fsm_summary' | 'service_result' | 'notes'>): string {
  if (checkedRestoration(fix)) return fix.fsm_summary;
  return fix.fsm_summary.split('\n').filter(line => !line.startsWith('Service at visit: Repaired and checked')).join('\n');
}

export function customerRepair(fix: Pick<FixRecord, 'action' | 'service_result' | 'notes'>): string {
  const work = `Work performed: ${fix.action}`;
  if (checkedRestoration(fix)) {
    return work + '\nService was working when we checked it during this visit.';
  }
  if (fix.service_result === 'unverified') return work + '\nWe were unable to verify service during this visit.';
  return work;
}

// A 412 may include the current record even if the connection drops before a
// refresh. Never copy a different visit's data into the report being edited.
export function newerReport(original: FixRecord, response: unknown): FixRecord | undefined {
  const parsed = FixRecordSchema.safeParse(response);
  if (!parsed.success) return;
  const next = parsed.data;
  if (next.id === original.id && next.job_id === original.job_id && next.asset_id === original.asset_id
    && (next.session_id ?? null) === (original.session_id ?? null) && next.version > original.version) return next;
}

export function canEditFix(record: EditAccess, user: Pick<User, 'id' | 'role'>, now = Date.now()): boolean {
  return user.role === 'lead' || user.role === 'admin'
    || (user.id === record.confirmed_by && !record.reviewed_at && now < Date.parse(record.editable_until));
}

export function fixFromRecord(record: Pick<FixRecord, 'root_cause' | 'action' | 'fault_codes' | 'parts_used' | 'refrigerant' | 'notes'>, unitRefrigerant: string | null): FixForm {
  return {
    ...emptyFix(unitRefrigerant),
    root_cause: record.root_cause,
    action: record.action,
    fault_codes: record.fault_codes ?? [],
    parts: record.parts_used.map(p => ({
      key: rowKey(), part_number: p.part_number, description: p.description ?? '', quantity: String(p.quantity),
    })),
    notes: record.notes ?? '',
    refrigerant: record.refrigerant.map((entry) => ({
      key: rowKey(),
      refrigerant: entry.refrigerant,
      recovered: String(entry.recovered_lb),
      charged: String(entry.charged_lb),
    })),
  };
}

export function toFixPatch(form: FixForm): FixPatch {
  const { root_cause, action, notes, fault_codes, parts_used, refrigerant } = toFixInput(form, { id: '', accepted: false });
  return { root_cause, action, notes, fault_codes, parts_used, refrigerant, ...(form.service_result ? { service_result: form.service_result } : {}) };
}

/** Preserve text as entered, including incomplete quantities that cannot
 * be converted into a valid PATCH when another editor has already saved. */
export function editSummary(form: FixForm): string {
  const codes = [...form.fault_codes, form.pendingCode].filter(Boolean);
  const fields = [
    [commonText.confirmedCause, form.root_cause],
    [commonText.completed, form.action],
    [repairText.serviceResult, form.service_result && repairText.serviceResults[form.service_result]],
    [commonText.serviceNotes, form.notes],
    [commonText.faultCodes, codes.join(', ')],
    ...form.parts.map(part => [commonText.part, [part.part_number, part.description, part.quantity && repairText.qty(part.quantity)].filter(Boolean).join(' · ')]),
    ...form.refrigerant.map(row => [commonText.refrigerant, [row.refrigerant, row.recovered && repairText.recovered(row.recovered),
      row.charged && repairText.charged(row.charged)].filter(Boolean).join(' · ')]),
  ];
  return [repairText.unsavedEdits, ...fields.filter(([, value]) => value).map(field => field.join('\n'))].join('\n\n');
}

export function refForParts(parts: FixRecord['parts_used']): string {
  return parts.map((part) => `${part.quantity} × ${part.part_number}${part.description ? ` ${part.description}` : ''}`).join(' · ');
}
