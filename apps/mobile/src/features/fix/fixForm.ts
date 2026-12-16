import type { Conclusion, FixRecordInput } from '@/api/schemas';
import { repairText } from '@/messages';

export type PartRow = { key: string; part_number: string; description: string; quantity: string };
export type RefrigerantRow = { key: string; refrigerant: string; recovered: string; charged: string };

export type FixForm = {
  service_result?: FixRecordInput['service_result'];
  symptom: string;
  root_cause: string;
  action: string;
  verification?: string;
  verificationFor?: FixRecordInput['service_result'];
  otherVerification?: string;
  workReviewed?: boolean;
  notes: string;
  fault_codes: string[];
  pendingCode?: string;
  parts: PartRow[];
  refrigerant: RefrigerantRow[];
  /** The unit's refrigerant, offered when adding a row. */
  unitRefrigerant: string | null;
};

export type FixErrors = {
  service_result?: string;
  symptom?: string;
  root_cause?: string;
  action?: string;
  verification?: string;
  parts?: { key: string; field: 'part_number' | 'quantity'; message: string };
  refrigerant?: { key: string; field: 'refrigerant' | 'recovered' | 'charged'; message: string };
  fault_codes?: string;
};

/** FixRecordInput limits. The phone reserves up to 500 characters of notes for verification. */
export const fixLimits = { verification: 500, symptom: 4000, root_cause: 2000, action: 4000, notes: 4000, faultCodes: 20, faultCode: 40, parts: 30, partNumber: 60, partDescription: 200, refrigerant: 5 };

const refrigerantPattern = /^R-?[0-9A-Z]+$/;
let rowCounter = 0;

export function rowKey(): string {
  rowCounter += 1;
  return `row-${rowCounter}`;
}

export function emptyFix(unitRefrigerant: string | null = null): FixForm {
  return { symptom: '', root_cause: '', action: '', notes: '', fault_codes: [], parts: [], refrigerant: [], unitRefrigerant };
}

// Accepting a cause supplies no evidence of work, fault codes or parts used.
export function fixFromAcceptedCause(proposal: Conclusion, refrigerant: string | null): FixForm {
  return {
    ...emptyFix(refrigerant),
    root_cause: proposal.cause,
    workReviewed: true,
  };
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
  if (!text.trim()) return part ? repairText.enterQuantity : repairText.enterAmount;
  if (text.trim().startsWith('-') || (part && value === 0)) {
    return part ? repairText.minQuantity : repairText.minAmount;
  }
  if (value === null) return repairText.decimals;
  if (value > (part ? 99_999_999.99 : 999_999.99)) {
    return part ? repairText.maxQuantity : repairText.maxAmount;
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
  if (codes.length > fixLimits.faultCodes) return repairText.tooManyCodes;
  if (codes.some(code => Array.from(code).length > fixLimits.faultCode)) {
    return repairText.codeTooLong;
  }
}

export function validateFix(form: FixForm, { symptomRequired }: { symptomRequired: boolean }): FixErrors {
  const errors: FixErrors = {};
  if (symptomRequired && !form.symptom.trim()) {
    errors.symptom = repairText.missingSymptom;
  }
  if (!form.root_cause.trim()) {
    errors.root_cause = repairText.missingCause;
  }
  if (!form.action.trim()) {
    errors.action = repairText.missingAction;
  }
  for (const { key, part_number, quantity } of form.parts) {
    const message = amountError(quantity, number(quantity), 'quantity');
    if (!part_number.trim()) {
      errors.parts = { key, field: 'part_number', message: repairText.missingPart };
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
      errors.refrigerant = { key, field: 'refrigerant', message: repairText.enterType };
    } else if (recoveredError) {
      errors.refrigerant = { key, field: 'recovered', message: recoveredError };
    } else if (chargedError) {
      errors.refrigerant = { key, field: 'charged', message: chargedError };
    } else if (out === 0 && added === 0) {
      errors.refrigerant = { key, field: 'charged', message: repairText.enterWeight };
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
  if (submitted.service_result && !form.service_result) errors.service_result = submitted.service_result;
  if (submitted.verification) {
    const reason = checkVerification(form, false);
    if (reason) errors.verification = reason;
  }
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
    ...(form.service_result ? { service_result: form.service_result } : {}),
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

export function splitVerification(notes: string) {
  const [check, ...rest] = notes.split('\n');
  return check?.startsWith('Verification: ')
    ? { verification: check.slice('Verification: '.length), notes: rest.join('\n') }
    : { notes };
}

export function withVerification(form: FixForm): FixForm {
  const value = singleLine(form.verification);
  return value ? { ...form, notes: [`Verification: ${value}`, form.notes.trim()].filter(Boolean).join('\n') } : form;
}

// Keep both entries in the draft. Only the selected one reaches the report.
export function selectService(form: FixForm, result: NonNullable<FixForm['service_result']>): Partial<FixForm> {
  const previous = form.service_result ?? form.verificationFor;
  const choice = { service_result: result, verificationFor: result };
  if (!previous || previous === result) return choice;
  return { ...choice, verification: form.otherVerification ?? '', otherVerification: form.verification };
}

// Keep the offline guard in step with domain.noServiceCheck. A positive
// result still has to be selected by the technician.
const noCheck = new Set([
  'no test', 'no test possible', 'no test performed', 'no test done',
  'test failed', 'final test failed', 'verification failed', 'test did not pass', 'test unsuccessful',
]);
const serviceSubject = '(?:service|repair|unit|system|operation|heating|cooling|it)';
const unableToCheck = new RegExp(
  `^(?:(?:i|we) )?(?:unable to|not able to|cannot|can not|could not|did not|can['’]t|couldn['’]t|didn['’]t) ` +
  `(?:test|verify|check)(?: (?:the )?${serviceSubject})?$`,
);
const negativeServiceResult = new RegExp(
  `^(?:(?:the )?${serviceSubject} )?` +
  `(?:(?:is |was )?(?:still )?not|(?:still )?(?:isn|wasn)['’]t|has(?: not|n['’]t) been) ` +
  `(?:tested|verified|checked|restored|working|heating|cooling)$`,
);

function noServiceCheck(text: string) {
  return text.split(/[.!?:;,()–—-]/).some(sentence => {
    const statement = sentence.split(/ because | due to /, 1)[0]!.trim();
    return noCheck.has(statement) || unableToCheck.test(statement) || negativeServiceResult.test(statement);
  });
}

export function checkVerification(form: Pick<FixForm, 'service_result' | 'verification'>, measured: boolean) {
  const text = singleLine(form.verification).toLowerCase();
  const placeholder = /^[. ]*(?:n[/.]a|[-–—])[. ]*$/.test(text);
  if (form.service_result === 'unverified') return text && !placeholder ? undefined : repairText.unverifiedReason;
  if (form.service_result === 'restored' && (placeholder || noServiceCheck(text))) {
    return repairText.testResult;
  }
  if (!text && !measured) return form.service_result ? repairText.testResult : repairText.verificationHint;
}

export function singleLine(value?: string | null) {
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
    input.service_result ? `Service at visit: ${repairText.serviceResults[input.service_result]}` : null,
    parts.length ? `Parts used: ${parts.join('; ')}` : null,
    refrigerant.length ? `Refrigerant: ${refrigerant.join('; ')}` : null,
    notes ? `Notes: ${notes}` : null,
  ].filter(Boolean).join('\n');
  const characters = Array.from(summary);
  return characters.length > 1500 ? characters.slice(0, 1499).join('') + '…' : summary;
}
