import type { FixRecordDraft, FixRecordInput } from '@/api/schemas';

export type PartRow = { key: string; part_number: string; description: string; quantity: string };
export type RefrigerantRow = { key: string; refrigerant: string; recovered: string; charged: string };

export type FixForm = {
  symptom: string;
  root_cause: string;
  action: string;
  notes: string;
  fault_codes: string[];
  parts: PartRow[];
  refrigerant: RefrigerantRow[];
  /** The unit's refrigerant, offered when adding a row. */
  unitRefrigerant: string | null;
};

export type FixErrors = Partial<Record<'symptom' | 'root_cause' | 'action' | 'parts' | 'refrigerant', string>>;

/** Limits from FixRecordInput in design/openapi.yaml. */
export const fixLimits = { symptom: 4000, root_cause: 2000, action: 4000, notes: 4000, faultCodes: 20, faultCode: 40, parts: 30, partNumber: 60, partDescription: 200, refrigerant: 5 };

const refrigerantPattern = /^R-?[0-9A-Z]+$/;
let rowCounter = 0;

export function rowKey(): string {
  rowCounter += 1;
  return `row-${rowCounter}`;
}

export function emptyFix(unitRefrigerant: string | null = null): FixForm {
  return { symptom: '', root_cause: '', action: '', notes: '', fault_codes: [], parts: [], refrigerant: [], unitRefrigerant };
}

export function fixFromDraft(draft: FixRecordDraft, unitRefrigerant: string | null): FixForm {
  return {
    ...emptyFix(unitRefrigerant),
    root_cause: draft.root_cause,
    action: draft.action,
    fault_codes: draft.fault_codes ?? [],
    parts: (draft.parts_used ?? []).map((p) => ({ key: rowKey(), part_number: p.part_number, description: p.description ?? '', quantity: String(p.quantity) })),
  };
}

export function normalizeRefrigerant(text: string): string {
  return text.trim().toUpperCase();
}

function number(text: string): number | null {
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(text.trim())) {
    return null;
  }
  return Number(text.trim());
}

export function validateFix(form: FixForm, { symptomRequired }: { symptomRequired: boolean }): FixErrors {
  const errors: FixErrors = {};
  if (symptomRequired && !form.symptom.trim()) {
    errors.symptom = 'Describe the symptom.';
  }
  if (!form.root_cause.trim()) {
    errors.root_cause = 'Say what caused the fault.';
  }
  if (!form.action.trim()) {
    errors.action = 'Say what you did.';
  }
  if (form.parts.some((p) => !p.part_number.trim() || (number(p.quantity) ?? 0) <= 0)) {
    errors.parts = 'Each part needs a part number and a quantity above zero.';
  }
  if (form.refrigerant.some((r) => !refrigerantPattern.test(normalizeRefrigerant(r.refrigerant)) || number(r.recovered) === null || number(r.charged) === null)) {
    errors.refrigerant = 'Use a refrigerant like R-410A and pounds of zero or more.';
  }
  return errors;
}

export function toFixInput(form: FixForm, { id, accepted }: { id: string; accepted: boolean }): FixRecordInput {
  const symptom = form.symptom.trim();
  return {
    id,
    ...(symptom ? { symptom } : {}),
    root_cause: form.root_cause.trim(),
    action: form.action.trim(),
    notes: form.notes.trim() || null,
    fault_codes: form.fault_codes.map((c) => c.trim()).filter(Boolean),
    accepted_brain_conclusion: accepted,
    parts_used: form.parts.map((p) => ({ part_number: p.part_number.trim(), description: p.description.trim() || null, quantity: number(p.quantity) ?? 0 })),
    refrigerant: form.refrigerant.map((r) => ({ refrigerant: normalizeRefrigerant(r.refrigerant), recovered_lb: number(r.recovered) ?? 0, charged_lb: number(r.charged) ?? 0 })),
  };
}

/** A local stand-in for the server's fsm_summary, for copying before it syncs. */
export function fsmPreview(form: FixForm, unitName: string | null): string {
  const input = toFixInput(form, { id: '', accepted: false });
  const lines = [
    unitName ? `Unit: ${unitName}` : null,
    input.symptom ? `Symptom: ${input.symptom}` : null,
    `Cause: ${input.root_cause}`,
    `Action: ${input.action}`,
    input.fault_codes.length ? `Fault codes: ${input.fault_codes.join(', ')}` : null,
    input.parts_used.length ? `Parts: ${input.parts_used.map((p) => `${p.part_number} ×${p.quantity}${p.description ? ` (${p.description})` : ''}`).join('; ')}` : null,
    input.refrigerant.length ? `Refrigerant: ${input.refrigerant.map((r) => `${r.refrigerant} recovered ${r.recovered_lb} lb, charged ${r.charged_lb} lb`).join('; ')}` : null,
    input.notes ? `Notes: ${input.notes}` : null,
  ];
  return lines.filter(Boolean).join('\n');
}
