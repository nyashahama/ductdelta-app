import { z } from 'zod';

import { StepCardSchema, units } from '@/api/schemas';
import type { Cache } from '@/offline/cache';
import { ownsData, type LocalStore, type SqlDatabase } from '@/offline/database';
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

// Older versions kept a single reading per visit. Leave that row in place
// until the technician edits, submits or discards the matching step.
export function readingDraftKey(userId: string, sessionId: string, cardSeq?: number) {
  const step = cardSeq === undefined ? '' : `reading:${cardSeq}:`;
  return draftPrefix(userId) + step + sessionId;
}

export function draftForCard(draft: SavedReadingDraft | null | undefined, cardSeq: number | undefined) {
  return draft?.cardSeq === cardSeq ? draft ?? null : null;
}

export async function readReadingDraft(cache: Cache, userId: string, sessionId: string, cardSeq: number) {
  const value = await cache.getMeta<unknown>(readingDraftKey(userId, sessionId, cardSeq))
    ?? await cache.getMeta<unknown>(readingDraftKey(userId, sessionId));
  return value === null ? null : draftForCard(savedReading.parse(value), cardSeq);
}

export function discardReadingDraft(store: LocalStore, userId: string, sessionId: string, reviewed: SavedReadingDraft) {
  return store.transaction(async db => {
    if (!await ownsData(db, userId)) return false;
    const result = await db.runAsync(`DELETE FROM sync_meta
      WHERE key IN (?, ?) AND CASE WHEN json_valid(value) THEN
        json_extract(value, '$.cardSeq') = ? AND json_extract(value, '$.savedAt') = ?
        AND json_extract(value, '$.text') = ? AND json_extract(value, '$.unit') = ? END`,
    [readingDraftKey(userId, sessionId, reviewed.cardSeq), readingDraftKey(userId, sessionId),
      reviewed.cardSeq, reviewed.savedAt, reviewed.text, reviewed.unit]);
    return result.changes > 0;
  });
}

export async function clearReadingDraft(db: SqlDatabase, userId: string, sessionId: string, cardSeq?: number) {
  const legacy = readingDraftKey(userId, sessionId);
  if (cardSeq === undefined) {
    const suffix = ':' + sessionId;
    await db.runAsync(`DELETE FROM sync_meta
      WHERE key = ? OR (key GLOB ? AND substr(key, -length(?)) = ?)`,
    [legacy, draftPrefix(userId) + 'reading:*', suffix, suffix]);
  } else {
    await db.runAsync(`DELETE FROM sync_meta WHERE key IN (?, ?)
      AND CASE WHEN json_valid(value) THEN json_extract(value, '$.cardSeq') = ? END`,
    [readingDraftKey(userId, sessionId, cardSeq), legacy, cardSeq]);
  }
}

export function writeReadingDraft(store: LocalStore, userId: string, sessionId: string, draft: ReadingDraft) {
  return store.transaction<SavedReadingDraft | null | false>(async db => {
    if (!await ownsData(db, userId)) return false;
    await clearReadingDraft(db, userId, sessionId, draft.cardSeq);
    if (!draft.text) return null;
    const key = readingDraftKey(userId, sessionId, draft.cardSeq);
    const value = { ...draft, savedAt: new Date().toISOString() };
    await db.runAsync('INSERT INTO sync_meta (key, value) VALUES (?, ?)', [key, JSON.stringify(value)]);
    return value;
  });
}
