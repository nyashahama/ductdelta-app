import { z } from 'zod';

import { ownsData, type LocalStore } from '@/offline/database';

import { rowKey, type FixForm } from './fixForm';

export type RepairContext = {
  kind: 'job' | 'session';
  id: string;
  assetId: string | null;
  proposal: number | null;
  evidence: string | null;
};

export type RepairDraft = { form: FixForm; after: number | null };
type SavedRepair = RepairDraft & { status: 'ready' | 'changed'; changedReading: boolean };
export const repairDraftKey = (userId: string, kind: RepairContext['kind'], id: string) => `draft:${userId}:repair:${kind}:${id}`;

// Keep text inputs verbatim, including incomplete decimal values. Row keys have
// meaning only for this render and must be fresh after a process restart.
const stored = z.object({
  assetId: z.string().nullable(), proposal: z.number().nullable(), evidence: z.string().nullable(),
  after: z.number().nullable(),
  form: z.object({
    symptom: z.string(), root_cause: z.string(), action: z.string(), notes: z.string(),
    fault_codes: z.array(z.string()), pendingCode: z.string().optional(), unitRefrigerant: z.string().nullable(),
    parts: z.array(z.object({ part_number: z.string(), description: z.string(), quantity: z.string() })),
    refrigerant: z.array(z.object({ refrigerant: z.string(), recovered: z.string(), charged: z.string() })),
  }),
});

export async function readRepairDraft(store: LocalStore, userId: string, context: RepairContext): Promise<SavedRepair | null> {
  return store.write(async db => {
    if (!await ownsData(db, userId)) return null;
    const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM sync_meta WHERE key = ?',
      [repairDraftKey(userId, context.kind, context.id)]);
    if (!row) return null;
    const draft = stored.parse(JSON.parse(row.value));
    const changed = draft.assetId !== context.assetId || draft.proposal !== context.proposal;
    const changedReading = draft.after !== null && draft.evidence !== context.evidence;
    return {
      status: changed ? 'changed' : 'ready',
      changedReading,
      after: changed || changedReading ? null : draft.after,
      form: {
        ...draft.form,
        parts: draft.form.parts.map(part => ({ ...part, key: rowKey() })),
        refrigerant: draft.form.refrigerant.map(entry => ({ ...entry, key: rowKey() })),
      },
    };
  });
}

export async function writeRepairDraft(store: LocalStore, userId: string, context: RepairContext, draft: RepairDraft | null): Promise<boolean> {
  return store.write(async db => {
    if (!await ownsData(db, userId)) return false;
    const key = repairDraftKey(userId, context.kind, context.id);
    if (!draft) await db.runAsync('DELETE FROM sync_meta WHERE key = ?', [key]);
    else await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [key, JSON.stringify({ ...context, ...draft })]);
    return true;
  });
}
