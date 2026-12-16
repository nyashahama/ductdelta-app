import { useQuery } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';

import { useApi, useSignedIn } from '@/auth/session';
import { useOnline } from '@/offline/network';

import { pending, visitHelp, type LeadRequest } from './receipts';

export const helpKey = (user: string, session: string) => ['visit-help', user, session];

export function useVisitHelp(id: string, enabled = true) {
  const { user } = useSignedIn();
  const api = useApi();
  const online = useOnline();
  const focused = useIsFocused();
  return useQuery({
    queryKey: helpKey(user.id, id), enabled: enabled && online && focused, retry: false, staleTime: 0,
    queryFn: ({ signal }) => api.get(`/v1/sessions/${id}/help`, visitHelp(user.id, id), { signal }),
    refetchInterval: query => query.state.data?.requests.some(pending) ? 15000 : false,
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
