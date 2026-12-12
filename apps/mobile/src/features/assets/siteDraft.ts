import { useQuery } from '@tanstack/react-query';

import { useSignedIn } from '@/auth/session';
import { useData } from '@/offline/DataProvider';

export function useSiteDrafts() {
  const { cache } = useData();
  const { user } = useSignedIn();
  return useQuery({ queryKey: ['site-drafts', user.id], queryFn: () => cache.siteDrafts(), staleTime: 0 });
}
