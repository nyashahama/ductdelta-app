import { useQuery } from '@tanstack/react-query';
import { router, useIsFocused, type Href } from 'expo-router';
import { FlatList } from 'react-native';

import { useSignedIn } from '@/auth/session';
import { earlierRepairRoute } from '@/features/fix/repairIndex';
import { backToProfile } from '@/features/me/ProfileDetails';
import { StorageUnavailable } from '@/features/RecordUnavailable';
import { commonText, draftText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { readDraftIndex, type DraftSummary } from '@/offline/draftIndex';
import { Divider, EmptyState, ListRow, Loading, Screen, space, Text, type IconName } from '@/ui';
import { TopBar } from '@/ui/TopBar';
import { useWorkTime } from '@/ui/useWorkTime';
import { distinctVisitTimes, type workTime } from '@/ui/workTime';

function action(target: NonNullable<DraftSummary['target']>): { title: string; icon: IconName; href: Href } {
  switch (target.kind) {
    case 'new': return { title: commonText.newJob, icon: 'briefcase-outline', href: '/job/new' };
    case 'lead-question': return { title: 'Question for a lead', icon: 'message-text-outline', href: { pathname: '/session/[id]/help', params: { id: target.id } } };
    case 'lead-reply': return { title: 'Reply to technician', icon: 'message-reply-outline', href: { pathname: '/help/[id]', params: { id: target.id } } };
    case 'follow-up': return { title: 'Visit follow-up', icon: 'clock-outline', href: { pathname: '/job/[id]/follow-up', params: { id: target.id } } };
    case 'site': return { title: commonText.equipment, icon: 'layers-outline', href: { pathname: '/job/[id]', params: { id: target.id } } };
    case 'reading': return { title: commonText.reading, icon: 'gauge', href: { pathname: '/session/[id]', params: { id: target.id, reading: String(target.cardSeq) } } };
    case 'job-repair': return target.visit
      ? { title: draftText.earlierRepair, icon: 'clipboard-outline', href: earlierRepairRoute(target.id, target.visit) }
      : { title: commonText.repairReport, icon: 'clipboard-outline', href: {
        pathname: target.checkUnit ? '/job/[id]' : '/job/[id]/close', params: { id: target.id },
      } };
    case 'session-repair': return {
      title: commonText.repairReport, icon: 'clipboard-outline',
      href: { pathname: '/session/[id]/close', params: target.manual ? { id: target.id, manual: '1' } : { id: target.id } },
    };
  }
}

function draftRows(drafts: DraftSummary[], dateTime: ReturnType<typeof workTime>['dateTime']) {
  const counts = new Map<string, number>();
  const serials = new Map<string, number>();
  const rows = drafts.map(item => {
    const link = item.target && action(item.target);
    const unitNotice = item.target?.kind === 'job-repair' && item.target.checkUnit ? draftText.checkUnit
      : item.unitChanged && commonText.unitChanged;
    const detail = [item.site, item.reference, item.step && commonText.step(item.step), unitNotice].filter(Boolean).join(' · ');
    const group = `${link?.title} ${detail}`.trim().replace(/\s+/g, ' ').toLowerCase();
    const unit = JSON.stringify([group, item.serial?.toLowerCase()]);
    counts.set(group, (counts.get(group) ?? 0) + 1);
    serials.set(unit, (serials.get(unit) ?? 0) + 1);
    return { item, link, group, unit, detail };
  });
  const times = distinctVisitTimes(rows.flatMap(({ item, unit, group, link }) =>
    link && counts.get(group) !== 1 && (!item.serial || serials.get(unit) !== 1) && item.openedAt
      ? [{ id: item.key, group: unit, at: item.openedAt }] : []), dateTime);
  return rows.map(({ item, link, group, detail }) => {
    if (link && counts.get(group) !== 1) {
      const serial = item.serial && commonText.serialShort(item.serial);
      const opened = times.get(item.key);
      detail = [detail, serial, opened && commonText.opened(opened)].filter(Boolean).join('\n');
    }
    return { key: item.key, link, detail };
  });
}

function DraftRow({ item }: { item: ReturnType<typeof draftRows>[number] }) {
  if (!item.link) return <ListRow title={draftText.unavailable} subtitle={draftText.cantOpen} icon="alert-circle-outline" />;
  const { title, href, icon } = item.link;
  const { detail } = item;
  return <ListRow title={title} icon={icon} subtitle={detail || null}
    accessibilityLabel={detail ? `${title}, ${detail.replace(/\n/g, ', ')}` : title} onPress={() => router.push(href)} />;
}

export default function Drafts() {
  const { user } = useSignedIn();
  const { store } = useData();
  const { dateTime } = useWorkTime();
  const drafts = useQuery({
    queryKey: ['drafts', user.id, 'list'], queryFn: () => readDraftIndex(store, user.id),
    enabled: useIsFocused(), networkMode: 'always', retry: false, staleTime: 0, gcTime: 0,
  });
  if (drafts.isError) return <StorageUnavailable retry={() => void drafts.refetch()} />;
  return (
    <>
      <TopBar title={draftText.title} onBack={backToProfile} />
      <Screen scroll={false} topInset={false} contentStyle={{ paddingHorizontal: space.xxl }}>
        {drafts.isPending || drafts.isFetching ? <Loading label={draftText.checking} /> : (
          <FlatList data={draftRows(drafts.data, dateTime)} renderItem={({ item }) => <DraftRow item={item} />}
            ItemSeparatorComponent={Divider} contentContainerStyle={{ paddingBottom: space.xxl }}
            ListHeaderComponent={drafts.data.length ? (
              <Text variant="subhead" tone="secondary" style={{ marginBottom: space.md }}>{draftText.choose}</Text>
            ) : undefined}
            ListEmptyComponent={<EmptyState title={draftText.empty} icon="pencil-outline" message={draftText.saveLocally} />} />
        )}
      </Screen>
    </>
  );
}
