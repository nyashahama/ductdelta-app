import { z } from 'zod';

import { JobSchema } from '@/api/schemas';
import { ownedDraft } from '@/offline/ownedDraft';

export const results = {
  awaiting_part: 'Waiting for a part', awaiting_approval: 'Waiting for approval',
  temporary: 'Temporary work', unable_to_verify: 'Unable to verify', needs_lead: 'Lead review needed',
};
const input = z.object({
  result: z.enum(['awaiting_part', 'awaiting_approval', 'temporary', 'unable_to_verify', 'needs_lead']),
  summary: z.string(), next_action: z.string(), owner_id: z.string(), update_by: z.string(),
});
const pending = input.extend({
  job_id: z.string(), owner_name: z.string(), owner_active: z.boolean(),
  update_by: z.iso.date(), overdue: z.boolean().optional(),
  reference: z.string(), site: z.string(), serial: z.string(),
});
export const planState = z.object({
  job: JobSchema, pending: pending.nullable(), owners: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type PlanState = z.infer<typeof planState>;
export const savedPlan = z.object({
  version: z.number().int().positive(), asset: z.string().nullable(), key: z.string().uuid(),
  input: input.extend({ result: input.shape.result.or(z.literal('')) }),
});
export type PlanDraft = z.infer<typeof savedPlan>;

// Drafts retain incomplete input. Only a real calendar date can be submitted.
const date = z.iso.date();
export function validUpdateDate(value: string) {
  return !value.startsWith('0000-') && date.safeParse(value).success;
}

export function typedUpdateDate(value: string) {
  return value.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
}

// The office may know it is a later day than the phone. Conversely, a
// screen can stay open across midnight or connect to an older server.
export function planOverdue(plan: NonNullable<PlanState['pending']>, today: string) {
  return plan.overdue === true || plan.update_by < today;
}

export function customerPlan(p: NonNullable<PlanState['pending']>) {
  return `${results[p.result]}. ${p.summary}\nNext step: ${p.next_action}\nWe’ll update you by ${p.update_by}.`;
}

export function initialPlan(job: PlanState['job'], current?: PlanState['pending']): PlanDraft {
  return {
    version: job.version, asset: job.asset_id ?? null, key: '',
    input: current ? input.parse(current) : {
      result: '', summary: '', next_action: '', owner_id: job.assigned_to ?? '', update_by: '',
    },
  };
}

export const { read: readPlan, save: savePlan, remove: deletePlan } = ownedDraft(savedPlan, 'follow-up');
