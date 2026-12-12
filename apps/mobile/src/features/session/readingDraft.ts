import { useQuery, useQueryClient } from '@tanstack/react-query';

import { useSignedIn } from '@/auth/session';
import { useData } from '@/offline/DataProvider';

import { discardReadingDraft, readReadingDraft, writeReadingDraft, type ReadingDraft, type SavedReadingDraft } from './readingDraftStore';

export function useReadingDraft(sessionId?: string | null) {
  const { user } = useSignedIn();
  const { cache, store } = useData();
  const client = useQueryClient();
  const queryKey = ['reading-draft', user.id, sessionId] as const;
  const query = useQuery({
    queryKey,
    enabled: !!sessionId,
    queryFn: () => readReadingDraft(cache, user.id, sessionId!),
  });
  return {
    ...query,
    async discard(reviewed: SavedReadingDraft) {
      if (!sessionId) return false;
      const removed = await discardReadingDraft(store, user.id, sessionId, reviewed);
      await Promise.all([
        client.invalidateQueries({ queryKey }),
        client.invalidateQueries({ queryKey: ['drafts', user.id] }),
      ]);
      return removed;
    },
    async save(draft: ReadingDraft | null) {
      if (sessionId && await writeReadingDraft(store, user.id, sessionId, draft)) {
        await client.invalidateQueries({ queryKey });
        return true;
      }
      return false;
    },
  };
}
