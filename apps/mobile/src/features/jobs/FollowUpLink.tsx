import { useQuery } from '@tanstack/react-query';
import { router, useIsFocused } from 'expo-router';

import type { ApiClient, ReadOptions } from '@/api/client';
import { ContractError } from '@/api/errors';
import { useApi, useSignedIn } from '@/auth/session';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { ListRow } from '@/ui';
import { useWorkTime } from '@/ui/useWorkTime';

import { planOverdue, planState, readPlan, results } from './followUp';

export const followUpKey = (id: string, user: string) => ['follow-up', id, user] as const;

export async function readOfficePlan(api: ApiClient, id: string, options: ReadOptions) {
  const path = `/v1/jobs/${id}/follow-up`;
  const state = await api.get(path, planState, options);
  if (state.job.id !== id || (state.pending && state.pending.job_id !== id)) {
    throw new ContractError(path, 'Received a plan for a different job');
  }
  return state;
}

export function useFollowUp(id: string, enabled = true) {
  const api = useApi();
  const { user } = useSignedIn();
  const online = useOnline();
  return useQuery({
    queryKey: followUpKey(id, user.id), enabled: enabled && online, retry: false, staleTime: 0,
    queryFn: ({ signal }) => readOfficePlan(api, id, { signal }),
  });
}

export function FollowUpLink({ id }: { id: string }) {
  const online = useOnline();
  const { user } = useSignedIn();
  const { store } = useData();
  const focused = useIsFocused();
  const { nearbyDates } = useWorkTime();
  const query = useFollowUp(id, focused);
  const draft = useQuery({
    queryKey: ['drafts', user.id, 'follow-up', id],
    queryFn: async () => Boolean(await readPlan(store, user.id, id)),
    enabled: focused, networkMode: 'always', retry: false, staleTime: 0, gcTime: 0,
  });
  const checking = query.isPending || query.fetchStatus !== 'idle';
  const pending = online && !checking && !query.isError && query.data?.pending;
  const late = pending && planOverdue(pending, nearbyDates().today);
  const current = pending ? [
    results[pending.result], pending.owner_active ? pending.owner_name : 'Inactive owner',
    late ? 'Update overdue' : '', pending.update_by,
  ].filter(Boolean).join(' · ') : '';
  const detail = draft.isError ? 'Couldn’t check the draft on this phone'
    : draft.isPending ? 'Checking for a draft…'
    : draft.data ? 'Continue your draft'
    : '';
  const prompt = !online ? 'Start a local draft · reconnect to check the current plan'
    : checking ? 'Checking the office plan and owner…'
    : query.isError ? 'Open to retry loading the plan' : 'Record an incomplete visit and keep the job open';
  const subtitle = detail && current ? detail + '. On file · ' + current : detail || current || prompt;
  return <ListRow title="Visit follow-up" subtitle={subtitle} icon="clock-outline" testID="follow-up"
    accessibilityLabel={'Visit follow-up. ' + subtitle}
    onPress={() => router.push({ pathname: '/job/[id]/follow-up', params: { id } })} />;
}
