import type { StoredStepCard, Unit } from '@/api/schemas';
import type { Cache } from '@/offline/cache';
import { ownsData, type LocalStore } from '@/offline/database';
import { draftPrefix } from '@/offline/workOwner';

export type ReadingDraft = {
  cardSeq: number;
  text: string;
  unit: Unit;
  expected?: StoredStepCard['expected'];
  cardTitle?: string;
  stepNumber?: number;
};

type SavedReadingDraft = ReadingDraft & { savedAt: string };

export const readingDraftKey = (userId: string, sessionId: string) => `${draftPrefix(userId)}${sessionId}`;

export function draftForCard(draft: SavedReadingDraft | null | undefined, cardSeq: number | undefined) {
  return draft?.cardSeq === cardSeq ? draft ?? null : null;
}

export function readReadingDraft(cache: Cache, userId: string, sessionId: string) {
  return cache.getMeta<SavedReadingDraft>(readingDraftKey(userId, sessionId));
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
