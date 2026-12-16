import { useQuery } from '@tanstack/react-query';

import { getFixRecord } from '@/api/endpoints';
import type { FixRecord } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { useData } from '@/offline/DataProvider';
import { useLastVisit, useOpeningCopy } from '@/offline/useOpeningCopy';
import { readVisit } from '@/offline/visitRead';

export function useFixRecord(id: string) {
  const api = useApi();
  const { cache } = useData();
  const queryKey = ['fix-record', id];
  const query = useQuery({
    queryKey,
    // A lead may have reviewed the report since this phone closed it.
    refetchOnMount: 'always',
    refetchOnReconnect: 'always',
    queryFn: ({ client, signal }) =>
      readVisit<FixRecord>(cache, client, ['fix-record', id], () => getFixRecord(api, id, { signal }), signal),
  });
  const opening = useOpeningCopy(queryKey, query, () => cache.getDoc<FixRecord>(`fix:${id}`));
  const last = useLastVisit(query);
  return { ...query, data: last ?? opening, opening: !!opening };
}
