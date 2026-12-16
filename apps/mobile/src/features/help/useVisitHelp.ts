import { useQuery } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';

import { recordUnavailable } from '@/api/errors';
import { useApi, useSignedIn } from '@/auth/session';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';

import { confirmedAnswers, pending, visitHelp, type LeadRequest } from './receipts';

export const helpKey = (user: string, session: string) => ['visit-help', user, session];

export function useVisitHelp(id: string, enabled = true) {
  const { user } = useSignedIn();
  const api = useApi();
  const { cache } = useData();
  const online = useOnline();
  const focused = useIsFocused();
  return useQuery({
    queryKey: helpKey(user.id, id), enabled: enabled && online && focused, retry: false, staleTime: 0,
    queryFn: async ({ signal }) => {
      const started = Date.now();
      try {
        const result = await api.get(`/v1/sessions/${id}/help`, visitHelp(user.id, id), { signal });
        const answers = confirmedAnswers(user.id, id).parse(result.requests.filter(r => r.status === 'answered'));
        await cache.putReplies(id, answers[0]?.job_id ?? '', answers, signal).catch(() => undefined);
        return result;
      } catch (error) {
        if (!signal.aborted && recordUnavailable(error)) {
          const key = ['replies', id] as const;
          const finish = cache.refusals?.remember(user.id, key, started);
          await cache.forgetVisit(key, started).then(() => finish?.()).catch(() => undefined);
        }
        throw error;
      }
    },
    refetchInterval: query => query.state.data?.requests.some(pending) ? 15000 : false,
  });
}

export function useSavedReplies(session: string, job: string) {
  const { user } = useSignedIn();
  const { cache } = useData();
  return useQuery({
    queryKey: ['saved-replies', user.id, session, job], networkMode: 'always', gcTime: 0, retry: false,
    queryFn: async () => {
      const saved = await cache.getDoc<{ job_id: string; replies: unknown }>(`replies:${session}`);
      if (!saved?._offline || saved.job_id !== job) return null;
      const replies = confirmedAnswers(user.id, session).safeParse(saved.replies);
      if (!replies.success || !replies.data.length || replies.data.some(r => r.job_id !== job)) return null;
      return { answers: replies.data, savedAt: saved._offline.savedAt };
    },
  });
}

export function statusLine(r: LeadRequest) {
  switch (r.status) {
    case 'sent': return `Sent to ${r.recipient_name}`;
    case 'acknowledged': return `Seen by ${r.recipient_name}`;
    case 'answered': return `Reply from ${r.recipient_name}`;
    case 'cancelled': return 'Request cancelled';
    case 'ended': return 'Visit ended without a reply';
  }
}
