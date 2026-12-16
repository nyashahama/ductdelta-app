import { useQuery } from '@tanstack/react-query';
import { router, useIsFocused } from 'expo-router';

import { useApi, useSignedIn } from '@/auth/session';
import { useOnline } from '@/offline/network';
import { ListRow } from '@/ui';

import { planState, results } from './followUp';

export function useFollowUp(id: string, enabled = true) {
  const api = useApi();
  const { user } = useSignedIn();
  const online = useOnline();
  return useQuery({
    queryKey: ['follow-up', id, user.id], enabled: enabled && online, retry: false, staleTime: 0,
    queryFn: ({ signal }) => api.get(`/v1/jobs/${id}/follow-up`, planState, { signal }),
  });
}

export function FollowUpLink({ id }: { id: string }) {
  const online = useOnline();
  const query = useFollowUp(id, useIsFocused());
  const pending = online && !query.isError && query.data?.pending;
  const subtitle = pending ? `${results[pending.result]} · ${pending.owner_active ? pending.owner_name : 'Inactive owner'} · ${pending.update_by}`
    : !online ? 'Start a local draft · reconnect to check the current plan'
    : query.isError ? 'Open to retry loading the plan' : 'Record an incomplete visit and keep the job open';
  return <ListRow title="Visit follow-up" subtitle={subtitle} icon="clock-outline" testID="follow-up"
    onPress={() => router.push({ pathname: '/job/[id]/follow-up', params: { id } })} />;
}
