import { router, useLocalSearchParams } from 'expo-router';
import { FlatList, StyleSheet, View } from 'react-native';

import { describeError } from '@/api/errors';
import { useSignedIn } from '@/auth/session';
import { issuePreview, workday } from '@/features/jobs/day';
import { useJobs, useListedJob } from '@/features/jobs/queries';
import type { JobListItem } from '@/features/jobs/queuedJobs';
import { Button, color, EmptyState, Icon, IconButton, Loading, palette, PressableScale, ScreenFooter, Text } from '@/ui';
import { Photo } from '@/ui/Photo';
import { TopBar } from '@/ui/TopBar';
import { equipmentName } from '@/ui/format';
import { useWorkTime } from '@/ui/useWorkTime';

function PastVisit({ job, first }: { job: JobListItem; first: boolean }) {
  const { visitDay, isToday } = useWorkTime();
  const { data } = useListedJob(job);
  const when = job.closed_at ?? job.opened_at;
  const { day, month, year } = visitDay(when);
  const site = data?.asset?.site_name;
  const report = data?.fix_record_id;
  const title = site || equipmentName(data?.asset) || 'Visit';
  const status = job.status === 'cancelled' ? 'Cancelled' : 'Closed';
  function open() {
    if (report) router.push({ pathname: '/fix/[id]', params: { id: report, fromHistory: 'true' } });
    else router.push({ pathname: '/job/[id]', params: { id: job.id } });
  }
  if (first && job.status === 'closed' && isToday(when)) {
    return (
      <View style={{ gap: 10, marginBottom: 16 }}>
        <Text variant="kicker" tone="secondary">Today    /    {day} {month}</Text>
        <PressableScale style={styles.latest} onPress={open} accessibilityRole="button" testID="history-latest">
          <View style={styles.site}>
            <Photo kind="unit" style={styles.thumb} />
            <View style={styles.copy}>
              <Text variant="title3" tone="inverse">{title}</Text>
              <Text variant="footnote" style={styles.secondary}>{job.external_ref || equipmentName(data?.asset) || status}</Text>
            </View>
            <Icon name="arrow-top-right" size={22} tint={palette.white} />
          </View>
          <View style={styles.rule} />
          <Text variant="headline" tone="inverse" numberOfLines={3}>{issuePreview(job.reported_fault) || status}</Text>
          <Text variant="smallStrong" style={styles.mint}>{report ? 'View service report' : 'View visit'}</Text>
        </PressableScale>
      </View>
    );
  }
  return (
    <PressableScale style={styles.row} onPress={open} accessibilityRole="button">
      <View style={styles.date}>
        <Text variant="title2">{day}</Text>
        <Text variant="kicker" tone="secondary">{month}</Text>
      </View>
      <View style={styles.copy}>
        <Text variant="headline">{title}</Text>
        {job.reported_fault && <Text variant="subhead" tone="secondary" numberOfLines={3}>{issuePreview(job.reported_fault)}</Text>}
        <Text variant="footnote" tone="secondary">{status}   ·   {year}</Text>
      </View>
      <Icon name="chevron-right" size={18} />
    </PressableScale>
  );
}

export default function History() {
  const { scope } = useLocalSearchParams<{ scope?: string }>();
  const { user } = useSignedIn();
  const jobs = useJobs(scope === 'anyone' && user.role !== 'tech' ? 'anyone' : 'me');
  const { history } = workday(jobs.data?.items ?? []);
  const back = () => router.canGoBack() ? router.back() : router.replace('/');
  return (
    <View style={styles.root}>
      <TopBar title="Workday" onBack={back} trailing={
        <IconButton icon="magnify" label="Search jobs" testID="find-job"
          onPress={() => router.push({ pathname: '/find-job', params: { scope } })} />
      } />
      <FlatList data={history} keyExtractor={item => item.id} contentContainerStyle={styles.content}
        initialNumToRender={6} refreshing={jobs.isRefetching} onRefresh={() => void jobs.refetch()}
        ListHeaderComponent={<Text accessibilityRole="header" variant="display" style={styles.title}>Past visits</Text>}
        renderItem={({ item, index }) => <PastVisit job={item} first={index === 0} />}
        ListFooterComponent={jobs.hasNextPage ? <Button label={jobs.isFetchNextPageError ? 'Retry loading visits' : 'Load earlier visits'}
          variant="quiet" loading={jobs.isFetchingNextPage} onPress={() => void jobs.fetchNextPage()} /> : undefined}
        ListEmptyComponent={jobs.hasNextPage ? undefined : jobs.isPending ? <Loading label="Loading visits" /> :
          <EmptyState icon="history" title={jobs.error ? 'History unavailable' : 'No past visits'}
            message={jobs.error ? describeError(jobs.error) : 'Closed and cancelled jobs will appear here.'} />} />
      <ScreenFooter><Button size="large" testID="today-jobs" label="Today’s jobs" variant="secondary" icon="layers" onPress={back} /></ScreenFooter>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.white },
  content: { paddingHorizontal: 24, paddingVertical: 12, maxWidth: 720, width: '100%', alignSelf: 'center' },
  title: { marginBottom: 21 },
  latest: { borderRadius: 22, backgroundColor: color.offline.bg, padding: 17, gap: 12 },
  thumb: { height: 54, width: 54, borderRadius: 14 },
  site: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  copy: { flex: 1, gap: 4 },
  secondary: { color: palette.blue200 },
  mint: { color: palette.aqua },
  rule: { height: 1, backgroundColor: '#343E50' },
  row: { minHeight: 116, flexDirection: 'row', alignItems: 'center', gap: 14, borderBottomColor: color.bg.sunken, borderBottomWidth: 1, paddingVertical: 10 },
  date: { width: 60, minHeight: 70, borderRadius: 14, backgroundColor: color.bg.surface, justifyContent: 'center', alignItems: 'center' },
});
