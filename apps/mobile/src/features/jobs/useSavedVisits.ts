import { useQuery } from '@tanstack/react-query';

import { useSignedIn } from '@/auth/session';
import { useData } from '@/offline/DataProvider';

import { savedVisits, type Scope } from './jobSearch';

export function useSavedVisits(scope: Scope, enabled = true) {
  const { store } = useData();
  const { user } = useSignedIn();
  return useQuery({
    queryKey: ['saved-visits', user.id, scope], queryFn: () => savedVisits(store, user, scope),
    enabled, staleTime: 0, gcTime: 0, retry: false,
  });
}
