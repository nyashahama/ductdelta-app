import type { Conclusion, FixRecordDraft, FixRecordInput } from '@/api/schemas';

export type PartRow = { key: string; part_number: string; description: string; quantity: string };
export type RefrigerantRow = { key: string; refrigerant: string; recovered: string; charged: string };

export type FixForm = {
  symptom: string;
  root_cause: string;
  action: string;
  notes: string;
  fault_codes: string[];
  pendingCode?: string;
  parts: PartRow[];
  refrigerant: RefrigerantRow[];
  /** The unit's refrigerant, offered when adding a row. */
  unitRefrigerant: string | null;
};

export type FixErrors = {
  symptom?: string;
  root_cause?: string;
  action?: string;
  parts?: { key: string; field: 'part_number' | 'quantity'; message: string };
  refrigerant?: { key: string; field: 'refrigerant' | 'recovered' | 'charged'; message: string };
  fault_codes?: string;
};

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

// The technician chose this proposal. A draft can add details, but cannot
// change the accepted cause. A blank fallback must not erase the local proposal.
export function fixFromAcceptedDraft(proposal: Conclusion, draft: FixRecordDraft | undefined, refrigerant: string | null): FixForm {
  const populated = draft && (draft.root_cause.trim() || draft.action.trim() || draft.parts_used?.length);
  return fixFromDraft({
    root_cause: proposal.cause,
    action: draft?.action.trim() || proposal.action,
    fault_codes: draft?.fault_codes,
    parts_used: populated ? draft.parts_used : proposal.parts?.map(part => ({ ...part, quantity: 1 })),
  }, refrigerant);
}

export function normalizeRefrigerant(text: string): string {
  return text.trim().toUpperCase();
}

function number(text: string): number | null {
  const decimal = text.trim().replace(',', '.');
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(decimal)) return null;
  const value = Number(decimal);
  return Number.isFinite(value) ? value : null;
}

function amountError(text: string, value: number | null, field: 'quantity' | 'lb') {
  const part = field === 'quantity';
  if (!text.trim()) return part ? 'Enter a quantity.' : 'Enter an amount or 0.';
  if (text.trim().startsWith('-') || (part && value === 0)) {
    return part ? 'Use at least 0.01.' : 'Use at least 0.';
  }
  if (value === null) return 'Use up to 2 decimal places.';
  if (value > (part ? 99_999_999.99 : 999_999.99)) {
    return part ? 'Maximum 99,999,999.99.' : 'Maximum 999,999.99 lb.';
  }
}

export function enteredCodes(form: FixForm): string[] {
  const codes = form.fault_codes.map(c => c.trim()).filter(Boolean);
  const pending = form.pendingCode?.trim().toUpperCase();
  if (pending && !codes.some(c => c.toUpperCase() === pending)) codes.push(pending);
  return codes;
}

// Uppercasing can expand a character. Validate the exact strings sent to
// the API, which counts Unicode code points rather than UTF-16 units.
export function faultCodeError(codes: string[]) {
  if (codes.length > fixLimits.faultCodes) return 'Remove a code before adding another.';
  if (codes.some(code => Array.from(code).length > fixLimits.faultCode)) {
    return 'Use at most 40 characters per fault code.';
  }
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
  for (const { key, part_number, quantity } of form.parts) {
    const message = amountError(quantity, number(quantity), 'quantity');
    if (!part_number.trim()) {
      errors.parts = { key, field: 'part_number', message: 'Enter a part number or remove this part.' };
    } else if (message) {
      errors.parts = { key, field: 'quantity', message };
    }
    if (errors.parts) break;
  }
  for (const { key, refrigerant, recovered, charged } of form.refrigerant) {
    const gas = normalizeRefrigerant(refrigerant);
    const out = number(recovered);
    const added = number(charged);
    const recoveredError = amountError(recovered, out, 'lb');
    const chargedError = amountError(charged, added, 'lb');
    if (!refrigerantPattern.test(gas) || gas.length > 20) {
      errors.refrigerant = { key, field: 'refrigerant', message: 'Enter the type, for example R-410A.' };
    } else if (recoveredError) {
      errors.refrigerant = { key, field: 'recovered', message: recoveredError };
    } else if (chargedError) {
      errors.refrigerant = { key, field: 'charged', message: chargedError };
    } else if (out === 0 && added === 0) {
      errors.refrigerant = { key, field: 'charged', message: 'Enter lb recovered or charged.' };
    }
    if (errors.refrigerant) break;
  }
  const codeError = faultCodeError(enteredCodes(form));
  if (codeError) errors.fault_codes = codeError;
  return errors;
}

/** Clear resolved errors while typing. Only Save can flag a new field or row. */
export function remainingFixErrors(form: FixForm, submitted: FixErrors): FixErrors {
  if (!Object.keys(submitted).length) return submitted;
  const errors = validateFix(form, { symptomRequired: !!submitted.symptom });
  if (!submitted.root_cause) delete errors.root_cause;
  if (!submitted.action) delete errors.action;
  if (!submitted.fault_codes) delete errors.fault_codes;
  if (errors.parts?.key !== submitted.parts?.key) delete errors.parts;
  if (errors.refrigerant?.key !== submitted.refrigerant?.key) delete errors.refrigerant;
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
    fault_codes: enteredCodes(form),
    accepted_brain_conclusion: accepted,
    parts_used: form.parts.map((p) => ({ part_number: p.part_number.trim(), description: p.description.trim() || null, quantity: number(p.quantity) ?? 0 })),
    refrigerant: form.refrigerant.map((r) => ({ refrigerant: normalizeRefrigerant(r.refrigerant), recovered_lb: number(r.recovered) ?? 0, charged_lb: number(r.charged) ?? 0 })),
  };
}

export type HandoffContext = {
  unitName: string | null;
  serial?: string | null;
  defaultSymptom: string | null | undefined;
};

function singleLine(value?: string | null) {
  return (value ?? '').replace(/[\s\u0085]+/g, ' ').trim();
}

/** Match domain.FormatFSMSummary while the report waits for sync (design/14 §6). */
export function fsmPreview(form: FixForm, { unitName, serial, defaultSymptom }: HandoffContext): string {
  const input = toFixInput(form, { id: '', accepted: false });
  const parts = input.parts_used.map(part => {
    const description = singleLine(part.description);
    return `${singleLine(part.part_number)}${description ? ' (' + description + ')' : ''} x${part.quantity}`;
  });
  const refrigerant = input.refrigerant.map(r => `${r.refrigerant} recovered ${r.recovered_lb} lb / charged ${r.charged_lb} lb`);
  const notes = singleLine(input.notes);
  const summary = [
    `Unit: ${singleLine(unitName)} (S/N ${singleLine(serial) || 'N/A'})`,
    `Symptom: ${singleLine(input.symptom || defaultSymptom)}`,
    input.fault_codes.length ? `Fault codes: ${singleLine(input.fault_codes.join(', '))}` : null,
    `Root cause: ${singleLine(input.root_cause)}`,
    `Action taken: ${singleLine(input.action)}`,
    parts.length ? `Parts used: ${parts.join('; ')}` : null,
    refrigerant.length ? `Refrigerant: ${refrigerant.join('; ')}` : null,
    notes ? `Notes: ${notes}` : null,
  ].filter(Boolean).join('\n');
  const characters = Array.from(summary);
  return characters.length > 1500 ? characters.slice(0, 1499).join('') + '…' : summary;
}
