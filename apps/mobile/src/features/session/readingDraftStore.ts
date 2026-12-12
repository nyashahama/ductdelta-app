import { z } from 'zod';

import { StepCardSchema, units } from '@/api/schemas';
import type { Cache } from '@/offline/cache';
import { ownsData, type LocalStore } from '@/offline/database';
import { draftPrefix } from '@/offline/workOwner';

const readingDraft = z.object({
  cardSeq: z.number().int().positive(),
  text: z.string().min(1),
  unit: z.enum(units),
  expected: StepCardSchema.shape.expected,
  cardTitle: z.string().optional(),
  stepNumber: z.number().int().positive().optional(),
});

export const savedReading = readingDraft.extend({ savedAt: z.string() });
export type ReadingDraft = z.infer<typeof readingDraft>;
export type SavedReadingDraft = z.infer<typeof savedReading>;

export const readingDraftKey = (userId: string, sessionId: string) => `${draftPrefix(userId)}${sessionId}`;

export function draftForCard(draft: SavedReadingDraft | null | undefined, cardSeq: number | undefined) {
  return draft?.cardSeq === cardSeq ? draft ?? null : null;
}

export async function readReadingDraft(cache: Cache, userId: string, sessionId: string) {
  const value = await cache.getMeta<unknown>(readingDraftKey(userId, sessionId));
  return value === null ? null : savedReading.parse(value);
}

export function discardReadingDraft(store: LocalStore, userId: string, sessionId: string, reviewed: SavedReadingDraft) {
  return store.transaction(async db => {
    if (!await ownsData(db, userId)) return false;
    const result = await db.runAsync(`DELETE FROM sync_meta
      WHERE key = ? AND json_extract(value, '$.cardSeq') = ? AND json_extract(value, '$.savedAt') = ?
        AND json_extract(value, '$.text') = ? AND json_extract(value, '$.unit') = ?`,
    [readingDraftKey(userId, sessionId), reviewed.cardSeq, reviewed.savedAt, reviewed.text, reviewed.unit]);
    return result.changes === 1;
  });
}

export function writeReadingDraft(store: LocalStore, userId: string, sessionId: string, draft: ReadingDraft | null) {
  return store.transaction(async (db) => {
    if (!await ownsData(db, userId)) {
      return false;
    }

    const key = readingDraftKey(userId, sessionId);
    if (draft?.text) {
      const value = { ...draft, savedAt: new Date().toISOString() };
      await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [key, JSON.stringify(value)]);
    } else {
      await db.runAsync('DELETE FROM sync_meta WHERE key = ?', [key]);
    }
    return true;
  });
}
