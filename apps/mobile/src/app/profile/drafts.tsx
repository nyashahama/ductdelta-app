import { useQuery } from '@tanstack/react-query';
import { router, useIsFocused, type Href } from 'expo-router';
import { FlatList } from 'react-native';

import { useSignedIn } from '@/auth/session';
import { backToProfile } from '@/features/me/ProfileDetails';
import { StorageUnavailable } from '@/features/RecordUnavailable';
import { useData } from '@/offline/DataProvider';
import { readDraftIndex, type DraftSummary } from '@/offline/draftIndex';
import { Divider, EmptyState, ListRow, Loading, Screen, space, Text, type IconName } from '@/ui';
import { TopBar } from '@/ui/TopBar';

function action(target: NonNullable<DraftSummary['target']>): { title: string; icon: IconName; href: Href } {
  switch (target.kind) {
    case 'new': return { title: 'New job', icon: 'briefcase-outline', href: '/job/new' };
    case 'site': return { title: 'Equipment', icon: 'layers-outline', href: { pathname: '/job/[id]', params: { id: target.id } } };
    case 'reading': return { title: 'Reading', icon: 'gauge', href: { pathname: '/session/[id]', params: { id: target.id, reading: String(target.cardSeq) } } };
    case 'job-repair': return { title: 'Repair report', icon: 'clipboard-outline', href: { pathname: '/job/[id]/close', params: { id: target.id } } };
    case 'session-repair': return {
      title: 'Repair report', icon: 'clipboard-outline',
      href: { pathname: '/session/[id]/close', params: target.manual ? { id: target.id, manual: '1' } : { id: target.id } },
    };
  }
}

function DraftRow({ item }: { item: DraftSummary }) {
  if (!item.target) return <ListRow title="Draft unavailable" subtitle="This version can’t open the draft. It stays on this phone." icon="alert-circle-outline" />;
  const { title, href, icon } = action(item.target);
  const detail = [item.site, item.reference, item.step ? `Step ${item.step}` : null].filter(Boolean).join(' · ');
  return <ListRow title={title} icon={icon} subtitle={detail || null}
    accessibilityLabel={detail ? `${title}, ${detail}` : title} onPress={() => router.push(href)} />;
}

export default function Drafts() {
  const { user } = useSignedIn();
  const { store } = useData();
  const drafts = useQuery({
    queryKey: ['drafts', user.id, 'list'], queryFn: () => readDraftIndex(store, user.id),
    enabled: useIsFocused(), networkMode: 'always', retry: false, staleTime: 0, gcTime: 0,
  });
  if (drafts.isError) return <StorageUnavailable retry={() => void drafts.refetch()} />;
  return (
    <>
      <TopBar title="Drafts" onBack={backToProfile} />
      <Screen scroll={false} topInset={false} contentStyle={{ paddingHorizontal: space.xxl }}>
        {drafts.isPending || drafts.isFetching ? <Loading label="Checking drafts" /> : (
          <FlatList data={drafts.data} renderItem={({ item }) => <DraftRow item={item} />}
            ItemSeparatorComponent={Divider} contentContainerStyle={{ paddingBottom: space.xxl }}
            ListHeaderComponent={drafts.data.length ? (
              <Text variant="subhead" tone="secondary" style={{ marginBottom: space.md }}>Choose a draft to continue. Opening it won’t submit your work.</Text>
            ) : undefined}
            ListEmptyComponent={<EmptyState title="No unfinished drafts" icon="pencil-outline" message="Drafts you save on this phone will appear here." />} />
        )}
      </Screen>
    </>
  );
}
