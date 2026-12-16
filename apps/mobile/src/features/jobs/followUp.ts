import { z } from 'zod';

import { JobSchema } from '@/api/schemas';
import { ownsData, type LocalStore } from '@/offline/database';
import { draftPrefix } from '@/offline/workOwner';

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

const planKey = (user: string, id: string) => `${draftPrefix(user)}follow-up:${id}`;

export function readPlan(store: LocalStore, user: string, id: string) {
  return store.write(async db => {
    if (!await ownsData(db, user)) return null;
    const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM sync_meta WHERE key = ?', [planKey(user, id)]);
    return row ? savedPlan.parse(JSON.parse(row.value)) : null;
  });
}

export function savePlan(store: LocalStore, user: string, id: string, draft: PlanDraft) {
  return store.write(async db => {
    if (!await ownsData(db, user)) throw new Error('Account changed');
    await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [planKey(user, id), JSON.stringify(draft)]);
  });
}

export function deletePlan(store: LocalStore, user: string, id: string, draft: PlanDraft) {
  return store.write(async db => {
    if (!await ownsData(db, user)) throw new Error('Account changed');
    await db.runAsync('DELETE FROM sync_meta WHERE key = ? AND value = ?', [planKey(user, id), JSON.stringify(draft)]);
  });
}
