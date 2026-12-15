import { useQuery } from '@tanstack/react-query';

import { useSignedIn } from '@/auth/session';
import { useData } from '@/offline/DataProvider';

export function useSiteDrafts(enabled = true) {
  const { cache } = useData();
  const { user } = useSignedIn();
  return useQuery({ queryKey: ['site-drafts', user.id], queryFn: () => cache.siteDrafts(), enabled, staleTime: 0 });
}
