import { useQuery, type QueryKey } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

import { ApiError, retryableRead } from '@/api/errors';
import { useSignedIn } from '@/auth/session';

import type { Cached } from './cache';
import { useOnline } from './network';

type ReadState = { status: 'pending' | 'error' | 'success'; error: unknown; data: unknown };

// A failed refresh retains the previous value in the query cache. Label
// only the displayed copy so live events and receipts can still replace it.
export function useLastVisit<T extends object>(query: {
  data: Cached<T> | undefined; isRefetchError: boolean; dataUpdatedAt: number;
}) {
  const { data, isRefetchError, dataUpdatedAt } = query;
  const online = useOnline();
  // A radio event can precede the next request by several seconds. Keep
  // the label until a response or receipt actually updates this snapshot.
  const [offlineAt, setOfflineAt] = useState<number>();
  const saved = !online || isRefetchError;
  if (saved && data && offlineAt !== dataUpdatedAt) setOfflineAt(dataUpdatedAt);
  const showCopy = saved || offlineAt === dataUpdatedAt;
  return useMemo(() => {
    if (!data || !showCopy || data._offline) return data;
    return { ...data, _offline: { savedAt: new Date(dataUpdatedAt).toISOString() } };
  }, [data, showCopy, dataUpdatedAt]);
}

function canShowCopy(live?: ReadState) {
  return !!live && !live.data && (live.status === 'pending' ||
    (live.error instanceof ApiError && retryableRead(live.error)));
}

/** Fill a slow first load or an outage without satisfying the live request.
 * An authoritative response always takes precedence. */
export function useOpeningCopy<T>(key: QueryKey, live: ReadState, read: () => Promise<T | null>, active = true) {
  const { user } = useSignedIn();
  const online = useOnline();
  const enabled = active && canShowCopy(live);
  const copy = useQuery({
    queryKey: [...key, 'opening', user.id],
    enabled,
    gcTime: 0,
    retry: false,
    queryFn: async ({ client, signal }) => {
      // Avoid flashing a saved list or reading every job twice on a fast link.
      if (online && live.status === 'pending') await new Promise(resolve => setTimeout(resolve, 400));
      if (signal.aborted || !canShowCopy(client.getQueryState(key))) return null;
      return read();
    },
  });
  return enabled ? copy.data ?? undefined : undefined;
}
