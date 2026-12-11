import { useQuery, useQueryClient } from '@tanstack/react-query';

import { useSignedIn } from '@/auth/session';
import { useData } from '@/offline/DataProvider';

import { readReadingDraft, writeReadingDraft, type ReadingDraft } from './readingDraftStore';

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
    async save(draft: ReadingDraft | null) {
      if (sessionId && await writeReadingDraft(store, user.id, sessionId, draft)) {
        await client.invalidateQueries({ queryKey });
        return true;
      }
      return false;
    },
  };
}
