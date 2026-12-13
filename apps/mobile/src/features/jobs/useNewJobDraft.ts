import { useQuery } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';

import { useSignedIn } from '@/auth/session';
import { useData } from '@/offline/DataProvider';

export function useNewJobDraft(screen: 'day' | 'form') {
  const { cache } = useData();
  const { user } = useSignedIn();
  const focused = useIsFocused();
  // Read the form after queued keystrokes. Refresh the Day shortcut on
  // return instead of redrawing the workday for every character.
  return useQuery({
    queryKey: ['new-job-draft', user.id, screen],
    queryFn: () => cache.newJobDraft(),
    enabled: screen === 'form' || focused,
    refetchOnMount: screen === 'form' ? 'always' : true,
    staleTime: screen === 'form' ? Infinity : 0,
    gcTime: 0, retry: false, networkMode: 'always',
  });
}
