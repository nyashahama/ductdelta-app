import { z } from 'zod';

import { uuidv7 } from '@/api/ids';
import { PartUsedSchema, RefrigerantEntrySchema, ServiceResultSchema } from '@/api/schemas';
import { checkVerification, fixLimits, singleLine } from '@/features/fix/fixForm';
import { serviceEvidence } from '@/features/fix/fixRecord';

import type { OutboxRow } from './outbox';

export const queuedFix = z.strictObject({
  service_result: ServiceResultSchema.optional(),
  id: z.string().min(1), symptom: z.string().optional(), root_cause: z.string(), action: z.string(),
  notes: z.string().nullish(), fault_codes: z.array(z.string()), accepted_brain_conclusion: z.boolean(),
  parts_used: z.array(PartUsedSchema.strict()), refrigerant: z.array(RefrigerantEntrySchema.strict()),
});

const sessionClose = z.strictObject({ fix_record: queuedFix });
const jobClose = sessionClose.extend({
  expected_asset_id: z.string().min(1).nullable(),
  expected_fix_count: z.number().int().nonnegative(),
});

export type ServiceCorrection = { reviewed: string; result: z.infer<typeof ServiceResultSchema>; verification: string };

// An older client could queue a failed test as proof of restoration. A
// timeout or a version conflict must never become a new report this way.
export function refusedCheck(row: OutboxRow) {
  if (row.status !== 'needs_attention' || row.last_status_code !== 422 || !row.last_error?.startsWith('validation:') ||
      row.method !== 'POST' || !row.resource_id || row.idempotency_key !== row.id) return null;
  const schema = row.path === `/v1/jobs/${row.resource_id}/close` ? jobClose
    : row.path === `/v1/sessions/${row.resource_id}/close` ? sessionClose : null;
  if (!schema) return null;
  try {
    const body = schema.parse(JSON.parse(row.body_json));
    const { service_result, notes } = body.fix_record;
    if (!service_result) return null;
    const evidence = serviceEvidence(notes ?? '');
    if (!checkVerification({ service_result, verification: evidence.verification }, !!evidence.reading)) return null;
    return { body, ...evidence };
  } catch {
    return null;
  }
}

export type RefusedCheck = NonNullable<ReturnType<typeof refusedCheck>>;

export function correctedNotes(review: RefusedCheck, text: string) {
  return [review.reading, 'Verification: ' + singleLine(text), review.notes].filter(Boolean).join('\n');
}

export function correctedCheck(review: RefusedCheck, change: ServiceCorrection) {
  const verification = singleLine(change.verification);
  if (!verification || verification.length > fixLimits.verification ||
      checkVerification({ service_result: change.result, verification }, false)) return null;
  const notes = correctedNotes(review, verification);
  if (notes.length > fixLimits.notes) return null;
  const fix = { ...review.body.fix_record, id: uuidv7(), service_result: change.result, notes };
  return { ...review.body, fix_record: fix };
}
