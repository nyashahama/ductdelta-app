import { useQuery } from '@tanstack/react-query';
import { router, useIsFocused } from 'expo-router';

import { useApi, useSignedIn } from '@/auth/session';
import { useOnline } from '@/offline/network';
import { Button } from '@/ui';

import { inbox } from './receipts';

export function useInbox(offset: number) {
  const api = useApi();
  const { user } = useSignedIn();
  const focused = useIsFocused();
  const online = useOnline();
  return useQuery({
    queryKey: ['lead-inbox', user.id, offset],
    enabled: focused && online && (user.role === 'lead' || user.role === 'admin'),
    retry: false, staleTime: 0, refetchInterval: 30000,
    queryFn: ({ signal }) => api.get(`/v1/help?offset=${offset}`, inbox(user.id), { signal }),
  });
}

export function InboxLink() {
  const query = useInbox(0);
  const ready = useOnline() && !query.isError && query.data;
  const count = ready && ready.items.length ? ` · ${ready.items.length}${ready.more ? '+' : ''} waiting` : '';
  return <Button label={`Lead inbox${count}`} variant={count ? 'secondary' : 'ghost'}
    icon="inbox-outline" testID="lead-inbox" onPress={() => router.push('/help')} />;
}
