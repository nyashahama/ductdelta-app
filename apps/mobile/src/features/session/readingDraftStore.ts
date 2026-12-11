import type { StoredStepCard, Unit } from '@/api/schemas';
import { cacheOwnerKey, type Cache } from '@/offline/cache';
import type { LocalStore } from '@/offline/database';

export type ReadingDraft = {
  cardSeq: number;
  text: string;
  unit: Unit;
  expected?: StoredStepCard['expected'];
  cardTitle?: string;
  stepNumber?: number;
};

type SavedReadingDraft = ReadingDraft & { savedAt: string };

const draftKey = (userId: string, sessionId: string) => `reading-draft:${userId}:${sessionId}`;

export function draftForCard(draft: SavedReadingDraft | null | undefined, cardSeq: number | undefined) {
  return draft?.cardSeq === cardSeq ? draft ?? null : null;
}

export function readReadingDraft(cache: Cache, userId: string, sessionId: string) {
  return cache.getMeta<SavedReadingDraft>(draftKey(userId, sessionId));
}

export function writeReadingDraft(store: LocalStore, userId: string, sessionId: string, draft: ReadingDraft | null) {
  return store.transaction(async (db) => {
    const owner = await db.getFirstAsync<{ value: string }>('SELECT value FROM sync_meta WHERE key = ?', [cacheOwnerKey]);
    if (owner?.value !== JSON.stringify(userId)) {
      return false;
    }

    const key = draftKey(userId, sessionId);
    if (draft?.text) {
      const value = { ...draft, savedAt: new Date().toISOString() };
      await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [key, JSON.stringify(value)]);
    } else {
      await db.runAsync('DELETE FROM sync_meta WHERE key = ?', [key]);
    }
    return true;
  });
}
