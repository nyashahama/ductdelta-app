import { z } from 'zod';

import { AssetSchema, JobDetailSchema, PartUsedSchema, RefrigerantEntrySchema } from '@/api/schemas';
import { sameUnit } from '@/features/assets/identification';
import { fixFromRecord } from '@/features/fix/fixRecord';
import { jobRepairContext, repairDraftKey } from '@/features/fix/repairDraftStore';

import type { SqlDatabase } from './database';
import { duplicateUnit } from './duplicateUnit';
import type { AttachmentRow, OutboxRow, Submission } from './outbox';
import { workOwner } from './workOwner';

export type UnitReplacement = { creation: string; link: string; report?: string };

const manualClose = z.strictObject({
  expected_asset_id: z.string().min(1),
  expected_fix_count: z.literal(0),
  fix_record: z.strictObject({
    id: z.string().min(1), symptom: z.string().optional(), root_cause: z.string(), action: z.string(),
    notes: z.string().nullish(), fault_codes: z.array(z.string()), accepted_brain_conclusion: z.literal(false),
    parts_used: z.array(PartUsedSchema.strict()), refrigerant: z.array(RefrigerantEntrySchema.strict()),
  }),
});

/** Only a single, held first repair can become an editable draft. Other
 * changes need separate review, including any report already sent. */
export function reviewUnit(jobId: string, rows: OutboxRow[]) {
  const pair = duplicateUnit(jobId, rows);
  if (!pair || pair.later.length > 1) return null;
  const [held] = pair.later;
  const ids = { creation: pair.create.id, link: pair.link.id };
  if (!held) return { ...pair, ids, fix: null };
  if (held.status !== 'needs_attention' || held.last_status_code !== 424 || held.method !== 'POST' ||
      held.path !== `/v1/jobs/${jobId}/close` || held.seq <= pair.link.seq) return null;
  try {
    const body = manualClose.parse(JSON.parse(held.body_json));
    if (body.expected_asset_id !== pair.entered.id) return null;
    return { ...pair, ids: { ...ids, report: held.id }, fix: body.fix_record };
  } catch {
    return null;
  }
}

export type UnitReview = NonNullable<ReturnType<typeof reviewUnit>>;
export class ReviewChanged extends Error {}

/** Recheck the reviewed records while holding the write lock. The caller
 * removes only these rows and inserts one ordinary job PATCH in the same
 * transaction. No repair is queued until the technician submits it again. */
export async function prepareUnitReplacement(db: SqlDatabase, userId: string, input: Submission): Promise<string[]> {
  const { resourceId, replaceUnit: ids } = input;
  const rows = await db.getAllAsync<OutboxRow>(
    'SELECT * FROM outbox_mutations WHERE user_id = ? AND resource_id = ?', [workOwner(userId), resourceId],
  );
  const review = reviewUnit(resourceId, rows);
  if (!ids || !review || review.create.id !== ids.creation || review.link.id !== ids.link ||
      review.later[0]?.id !== ids.report || input.method !== 'PATCH' || input.path !== review.link.path ||
      !input.id || rows.some(row => row.id === input.id) || input.idempotencyKey !== input.id ||
      input.before?.length || input.attachments?.length || input.ifMatch !== review.link.if_match ||
      Object.keys(input.body).length !== 1 || input.body.asset_id !== review.existing.id) throw new ReviewChanged();

  // The only capture covered by this confirmation is the label photo.
  const files = await db.getAllAsync<AttachmentRow>(`
    SELECT a.* FROM local_attachments a JOIN outbox_mutations m ON m.id = a.mutation_id
    WHERE m.user_id = ? AND m.resource_id = ?`, [workOwner(userId), resourceId]);
  if (files.length > 1 || files.some(file => file.kind !== 'photo' || file.mutation_id !== ids.creation ||
      (file.uploaded_key ?? file.local_ref) !== review.entered.nameplate_photo_key)) throw new ReviewChanged();

  const key = repairDraftKey(userId, 'job', resourceId);
  const current = await db.getFirstAsync<{ job: string; unit: string }>(`
    SELECT j.payload_json AS job, a.payload_json AS unit FROM cached_jobs j JOIN cached_assets a ON a.id = ?
    WHERE j.id = ? AND NOT EXISTS (SELECT 1 FROM sync_meta WHERE key = ?)`, [review.existing.id, resourceId, key]);
  if (!current) throw new ReviewChanged();
  const job = JobDetailSchema.parse(JSON.parse(current.job));
  const unit = AssetSchema.parse(JSON.parse(current.unit));
  if (job.id !== resourceId || job.assigned_to !== userId || job.asset_id || job.asset ||
      job.fix_record_id || job.fix_record_ids?.length || (job.session && job.session.status !== 'abandoned') ||
      (job.status !== 'open' && job.status !== 'in_progress') || input.ifMatch !== `"${job.version}"` ||
      unit.id !== review.existing.id || !sameUnit(unit, review.entered.manufacturer_text, review.entered.serial) ||
      JSON.stringify(unit) !== JSON.stringify(AssetSchema.parse(input.unitPreview))) throw new ReviewChanged();

  if (review.fix) {
    const form = fixFromRecord(review.fix, unit.refrigerant ?? null);
    form.symptom = review.fix.symptom ?? '';
    const draft = { ...jobRepairContext(job, unit.id), after: null, form };
    await db.runAsync('INSERT INTO sync_meta (key, value) VALUES (?, ?)', [key, JSON.stringify(draft)]);
  }
  return rows.map(row => row.id);
}
