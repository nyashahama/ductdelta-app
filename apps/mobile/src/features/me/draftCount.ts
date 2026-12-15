import { useQuery } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';

import { useSignedIn } from '@/auth/session';
import { draftText } from '@/messages';
import { useData } from '@/offline/DataProvider';

export function useDraftCount(check: 'count' | 'sign-out' = 'count') {
  const { user } = useSignedIn();
  const { cache } = useData();
  // Refresh when a form closes. Sign-out always makes its own check.
  return useQuery({
    queryKey: ['drafts', user.id, check],
    enabled: useIsFocused(),
    queryFn: () => cache.draftCount(),
    networkMode: 'always', gcTime: 0, staleTime: 0, retry: false,
  });
}

export function draftLink(drafts: ReturnType<typeof useDraftCount>): string | null {
  if (drafts.isError) return draftText.checkSaved;
  if (!drafts.data) return null;
  return draftText.unfinishedCount(drafts.data);
}
