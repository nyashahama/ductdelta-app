import { z } from 'zod';

import { ServiceResultSchema, type JobDetail } from '@/api/schemas';
import { ownsData, type LocalStore } from '@/offline/database';
import { draftPrefix } from '@/offline/workOwner';

import { emptyFix, rowKey, type FixForm } from './fixForm';

export type RepairContext = {
  kind: 'job' | 'session';
  id: string;
  assetId: string | null;
  fixCount?: number;
  proposal: number | null;
  technicianStopped?: boolean;
  evidence: string | null;
};

type RepairJob = Pick<JobDetail, 'id' | 'fix_record_ids' | 'fix_record_id'>;

/** Confirmed repairs stay attached when a lead reopens this job. */
export function jobRepairContext(job: RepairJob, assetId: string | null) {
  const fixCount = job.fix_record_ids?.length ?? (job.fix_record_id ? 1 : 0);
  return { kind: 'job', id: job.id, assetId, fixCount, proposal: null, evidence: null } as const;
}

export type RepairDraft = { form: FixForm; after: number | null };
export type RepairSnapshot = { key: string; value: string };
type SavedRepair = RepairDraft & { snapshot: RepairSnapshot; status: 'ready' | 'changed' | 'reopened' | 'manual-draft' | 'safety-stop'; changedReading: boolean };
export const repairDraftKey = (userId: string, kind: RepairContext['kind'], id: string) => `${draftPrefix(userId)}repair:${kind}:${id}`;

// Keep text inputs verbatim, including incomplete decimal values. Row keys have
// meaning only for this render and must be fresh after a process restart.
export const savedRepair = z.object({
  assetId: z.string().nullable(), proposal: z.number().nullable(), evidence: z.string().nullable(),
  fixCount: z.number().int().nonnegative().optional(), after: z.number().nullable(),
  form: z.object({
    service_result: ServiceResultSchema.optional(),
    verificationFor: ServiceResultSchema.optional(), otherVerification: z.string().optional(),
    verification: z.string().optional(), workReviewed: z.boolean().optional(),
    symptom: z.string(), root_cause: z.string(), action: z.string(), notes: z.string(),
    fault_codes: z.array(z.string()), pendingCode: z.string().optional(), unitRefrigerant: z.string().nullable(),
    parts: z.array(z.object({ part_number: z.string(), description: z.string(), quantity: z.string() })),
    refrigerant: z.array(z.object({ refrigerant: z.string(), recovered: z.string(), charged: z.string() })),
  }),
});

export type RepairIndex = Record<RepairContext['kind'], Record<string, 'manual' | 'guided'>>;

/** Keep repair text out of the schedule. Only the local destination is needed. */
export async function readRepairIndex(store: LocalStore, userId: string): Promise<RepairIndex> {
  return store.write(async db => {
    const index: RepairIndex = { job: {}, session: {} };
    if (!await ownsData(db, userId)) return index;
    const prefix = `${draftPrefix(userId)}repair:`;
    const rows = await db.getAllAsync<{ key: string; proposal: number | null }>(
      `SELECT key, CASE WHEN json_valid(value) THEN json_extract(value, '$.proposal') END AS proposal
       FROM sync_meta WHERE key GLOB ?`, [`${prefix}*`],
    );
    for (const row of rows) {
      const [kind, id] = row.key.slice(prefix.length).split(':');
      if (id && (kind === 'session' || kind === 'job')) {
        index[kind][id] = row.proposal === null ? 'manual' : 'guided';
      }
    }
    return index;
  });
}

export async function readRepairDraft(store: LocalStore, userId: string, context: RepairContext): Promise<SavedRepair | null> {
  return store.write(async db => {
    if (!await ownsData(db, userId)) return null;
    const key = repairDraftKey(userId, context.kind, context.id);
    const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM sync_meta WHERE key = ?', [key]);
    if (!row) return null;
    const draft = savedRepair.parse(JSON.parse(row.value));
    const sameUnit = draft.assetId === context.assetId;
    // Older job drafts can safely resume on the first visit only.
    const reopened = context.kind === 'job' && (draft.fixCount ?? 0) !== (context.fixCount ?? 0);
    const stopped = context.kind === 'session' && context.technicianStopped && draft.proposal !== null;
    const changed = stopped || reopened || !sameUnit || draft.proposal !== context.proposal;
    const manual = sameUnit && context.kind === 'session' && draft.proposal === null && context.proposal !== null;
    const changedReading = draft.after !== null && (context.technicianStopped || draft.evidence !== context.evidence);
    return {
      snapshot: { key, value: row.value },
      status: stopped ? 'safety-stop' : manual ? 'manual-draft' : reopened ? 'reopened' : changed ? 'changed' : 'ready',
      changedReading,
      after: changed || changedReading ? null : draft.after,
      form: {
        ...draft.form,
        // Never present a disputed suggestion as the technician's finding.
        // Older releases also prefilled work and parts. Keep the original
        // bytes for compare-and-discard, including the technician's notes.
        ...(stopped ? { root_cause: '' } : {}),
        ...(stopped && !draft.form.workReviewed ? { action: '' } : {}),
        ...(changed || changedReading ? {
          service_result: undefined, verificationFor: draft.form.service_result ?? draft.form.verificationFor,
        } : {}),
        parts: stopped && !draft.form.workReviewed ? [] : draft.form.parts.map(part => ({ ...part, key: rowKey() })),
        refrigerant: draft.form.refrigerant.map(entry => ({ ...entry, key: rowKey() })),
      },
    };
  });
}

export async function writeRepairDraft(store: LocalStore, userId: string, context: RepairContext, draft: RepairDraft): Promise<boolean> {
  return store.write(async db => {
    if (!await ownsData(db, userId)) return false;
    const key = repairDraftKey(userId, context.kind, context.id);
    const value = JSON.stringify({ ...context, form: draft.form, after: draft.after });
    await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [key, value]);
    return true;
  });
}

// Compare the stored bytes. A rendered form has fresh row keys and may
// deliberately omit a follow-up for a reading that was since corrected.
export function discardRepairDraft(store: LocalStore, userId: string, context: RepairContext, reviewed: RepairSnapshot): Promise<boolean> {
  return store.write(async db => {
    const key = repairDraftKey(userId, context.kind, context.id);
    if (key !== reviewed.key || !await ownsData(db, userId)) return false;
    const deleted = await db.runAsync('DELETE FROM sync_meta WHERE key = ? AND value = ?', [key, reviewed.value]);
    return deleted.changes === 1;
  });
}

type SymptomResult = { kind: 'ready' | 'changed' | 'unavailable' } | { kind: 'choose'; previous: string };

/** Hand the edited symptom to a manual report without putting it in a URL.
 * Compare under the same write lock so a late choice cannot overwrite newer work. */
export async function carrySymptom(
  store: LocalStore, userId: string, job: RepairJob, assetId: string, refrigerant: string | null,
  description: string, replace?: string,
): Promise<SymptomResult> {
  const symptom = description.trim();
  if (!symptom) return { kind: 'ready' };
  return store.transaction(async db => {
    if (!await ownsData(db, userId)) return { kind: 'unavailable' };
    const context = jobRepairContext(job, assetId);
    const key = repairDraftKey(userId, 'job', job.id);
    const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM sync_meta WHERE key = ?', [key]);
    const saved = row ? savedRepair.parse(JSON.parse(row.value)) : null;
    if (saved && (saved.assetId !== assetId || saved.proposal !== null || (saved.fixCount ?? 0) !== context.fixCount)) return { kind: 'changed' };
    const previous = saved?.form.symptom;
    if (previous?.trim() === symptom) return { kind: 'ready' };
    if (previous?.trim() && previous !== replace) return { kind: 'choose', previous };
    const draft = {
      ...context, after: null,
      form: { ...(saved?.form ?? emptyFix(refrigerant)), symptom },
    };
    await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [key, JSON.stringify(draft)]);
    return { kind: 'ready' };
  });
}
