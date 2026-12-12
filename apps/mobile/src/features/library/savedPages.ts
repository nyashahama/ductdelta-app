import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';

import { useData } from '@/offline/DataProvider';

export function openSavedPages() {
  router.navigate({ pathname: '/library', params: { saved: '1' } });
}

export function useSavedPageCount(enabled = true) {
  const { cache } = useData();
  return useQuery({ queryKey: ['library-saved', 'count'], enabled, queryFn: () => cache.pageCount() });
}
