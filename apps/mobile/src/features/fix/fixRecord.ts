import type { FixRecord, FixRecordInput, User } from '@/api/schemas';

import { fixFromDraft, rowKey, toFixInput, type FixForm } from './fixForm';

type EditAccess = Pick<FixRecord, 'confirmed_by' | 'reviewed_at' | 'editable_until'>;
export type FixPatch = Pick<FixRecordInput, 'root_cause' | 'action' | 'notes' | 'fault_codes' | 'parts_used' | 'refrigerant'>;

export function canEditFix(record: EditAccess, user: Pick<User, 'id' | 'role'>, now = Date.now()): boolean {
  return user.role === 'lead' || user.role === 'admin'
    || (user.id === record.confirmed_by && !record.reviewed_at && now < Date.parse(record.editable_until));
}

export function fixFromRecord(record: Pick<FixRecord, 'root_cause' | 'action' | 'fault_codes' | 'parts_used' | 'refrigerant' | 'notes'>, unitRefrigerant: string | null): FixForm {
  return {
    ...fixFromDraft(record, unitRefrigerant),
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
  return { root_cause, action, notes, fault_codes, parts_used, refrigerant };
}

export function refForParts(parts: FixRecord['parts_used']): string {
  return parts.map((part) => `${part.quantity} × ${part.part_number}${part.description ? ` ${part.description}` : ''}`).join(' · ');
}
