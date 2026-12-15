import { skipToken, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';

import { ApiError, recordUnavailable } from '@/api/errors';
import { useSignedIn } from '@/auth/session';

type Refusals = Record<string, ApiError>;

/** A refused list must not return when we switch to a local query or
 * retry over a slow link. Keep only refused filters in this session.
 * Clearing the signed-in query client also clears these markers. */
export function useListAccess(filter: QueryKey) {
  const { user } = useSignedIn();
  const client = useQueryClient();
  const queryKey = ['list-refusals', user.id];
  const key = JSON.stringify(filter);
  const { data: refusal } = useQuery({
    queryKey, queryFn: skipToken, gcTime: Infinity,
    select: (blocked: Refusals) => blocked[key],
  });

  async function read<T>(signal: AbortSignal, request: () => Promise<T>) {
    try {
      const result = await request();
      if (!signal.aborted && client.getQueryData<Refusals>(queryKey)?.[key]) {
        client.setQueryData<Refusals>(queryKey, blocked => {
          const remaining = { ...blocked };
          delete remaining[key];
          return remaining;
        });
      }
      return result;
    } catch (error) {
      if (!signal.aborted && error instanceof ApiError && recordUnavailable(error)) {
        client.setQueryData<Refusals>(queryKey, blocked => ({ ...blocked, [key]: error }));
      }
      throw error;
    }
  }

  return { refusal, read };
}
