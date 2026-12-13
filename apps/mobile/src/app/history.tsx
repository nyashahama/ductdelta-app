import { router, useLocalSearchParams } from 'expo-router';
import { FlatList, StyleSheet, useWindowDimensions, View } from 'react-native';

import { describeError, recordUnavailable } from '@/api/errors';
import { useSignedIn } from '@/auth/session';
import { issuePreview, visitReferences, workday } from '@/features/jobs/day';
import { useListedJob, usePastVisits, useSavedReports } from '@/features/jobs/queries';
import type { JobListItem } from '@/features/jobs/queuedJobs';
import { assetText, commonText, jobText, statusText, timeText } from '@/messages';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, EmptyState, Icon, IconButton, Loading, palette, PressableScale, ScreenFooter, Text } from '@/ui';
import { Photo } from '@/ui/Photo';
import { ResultsHeading } from '@/ui/SearchField';
import { TopBar } from '@/ui/TopBar';
import { equipmentName } from '@/ui/format';
import { useWorkTime } from '@/ui/useWorkTime';

function PastVisit({ job, first, compact, reports, reference }: {
  job: JobListItem; first: boolean; compact: boolean; reports?: ReadonlyMap<string, string>; reference?: string;
}) {
  const { visitDay, isToday } = useWorkTime();
  const detail = useListedJob(job);
  if (recordUnavailable(detail.error)) return null;
  const data = detail.data ?? job;
  const when = job.closed_at ?? job.opened_at;
  const { day, month, year } = visitDay(when);
  const site = data.asset?.site_name;
  const report = data.fix_record_id && (!reports || reports.get(data.fix_record_id) === job.id) ? data.fix_record_id : null;
  const title = site || equipmentName(data.asset) || job.external_ref || commonText.visit;
  const status = job.status === 'cancelled' ? statusText.cancelled : statusText.closed;
  function open() {
    if (report) router.push({ pathname: '/fix/[id]', params: { id: report, fromHistory: 'true' } });
    else router.push({ pathname: '/job/[id]', params: { id: job.id } });
  }
  if (first && job.status === 'closed' && isToday(when)) {
    return (
      <View style={{ gap: 10, marginBottom: 16 }}>
        <Text variant="kicker" tone="secondary">{jobText.todayDate(day, month)}</Text>
        <PressableScale style={styles.latest} onPress={open} accessibilityRole="button" testID="history-latest">
          <View style={styles.site}>
            <Photo kind="unit" style={styles.thumb} />
            <View style={styles.copy}>
              <Text variant="title3" tone="inverse">{title}</Text>
              <Text variant="footnote" style={styles.secondary}>{reference || job.external_ref || equipmentName(data.asset) || status}</Text>
            </View>
            <Icon name="arrow-top-right" size={22} tint={palette.white} />
          </View>
          <View style={styles.rule} />
          <Text variant="headline" tone="inverse" numberOfLines={3}>{issuePreview(job.reported_fault) || status}</Text>
          <Text variant="smallStrong" style={styles.mint}>{report ? commonText.viewServiceReport : commonText.viewVisit}</Text>
        </PressableScale>
      </View>
    );
  }
  return (
    <PressableScale style={styles.row} onPress={open} accessibilityRole="button">
      {!compact && <View style={styles.date}>
        <Text variant="title2">{day}</Text>
        <Text variant="kicker" tone="secondary">{month}</Text>
      </View>}
      <View style={styles.copy}>
        <Text variant="headline">{title}</Text>
        {reference && <Text variant="footnote" tone="secondary">{reference}</Text>}
        {job.reported_fault && <Text variant="subhead" tone="secondary" numberOfLines={3}>{issuePreview(job.reported_fault)}</Text>}
        <Text variant="footnote" tone="secondary">{status} · {compact ? timeText.shortDate(day, month, year) : year}</Text>
      </View>
      <Icon name="chevron-right" size={18} />
    </PressableScale>
  );
}

export default function History() {
  const { scope } = useLocalSearchParams<{ scope?: string }>();
  const { user } = useSignedIn();
  const online = useOnline();
  const jobs = usePastVisits(scope === 'anyone' && user.role !== 'tech' ? 'anyone' : 'me');
  const reports = useSavedReports(jobs.saved);
  const clock = useWorkTime();
  const failed = !!jobs.refusal || (jobs.isError && !jobs.isFetchNextPageError && !jobs.opening);
  const { history } = workday(failed ? [] : jobs.visits);
  const { width, fontScale } = useWindowDimensions();
  const compact = width / fontScale < 300;
  const references = visitReferences(history, clock, { separateLines: width / fontScale < 380 });
  const checking = jobs.opening && jobs.isFetching;
  const showSaved = jobs.saved && history.length > 0 && !failed;
  const available = jobs.saved ? reports.data ?? new Map<string, string>() : undefined;
  const retry = <Button label={commonText.tryAgain} variant="secondary" onPress={() => void jobs.refetch()} />;
  const back = () => router.canGoBack() ? router.back() : router.replace('/');
  return (
    <View style={styles.root}>
      <TopBar title={jobText.workday} onBack={back} trailing={
        <IconButton icon="magnify" label={jobText.searchJobs} testID="find-job"
          onPress={() => router.push({ pathname: '/find-job', params: { scope } })} />
      } />
      <FlatList data={history} keyExtractor={item => item.id} contentContainerStyle={styles.content}
        initialNumToRender={6} windowSize={7} refreshing={jobs.isRefetching} onRefresh={() => void jobs.refetch()}
        ListHeaderComponent={<View style={styles.heading}>
          <ResultsHeading title={checking ? assetText.savedVisits : jobText.pastVisits}
            variant={compact ? 'title2' : 'display'} checking={checking} />
          {jobs.refusal && jobs.isFetching ? <Loading label={commonText.checkingAccess} /> :
          failed ? <Banner tone="danger" title={jobText.historyFailed} action={online || !jobs.refusal ? retry : undefined}>
            {describeError(jobs.refusal ?? jobs.error)}
          </Banner> : showSaved && !checking && (
            compact && !online ? <Banner tone="offline">{assetText.savedOnly}</Banner> :
              <Banner title={assetText.savedVisits} tone={online ? 'info' : 'offline'} action={online && !jobs.isFetching ? retry : undefined}>
                {online ? jobText.historyLimited : jobText.reconnectFull}
              </Banner>
          )}
        </View>}
        renderItem={({ item, index }) => <PastVisit job={item} compact={compact} first={index === 0} reports={available} reference={references.get(item.id)} />}
        ListFooterComponent={!failed && jobs.hasNextPage ? <Button label={jobs.isFetchNextPageError ? jobText.retryVisits : jobText.loadEarlier}
          variant="quiet" loading={jobs.isFetchingNextPage} onPress={() => void jobs.fetchNextPage()} /> : undefined}
        ListEmptyComponent={failed || jobs.hasNextPage ? undefined : jobs.isPending ? <Loading label={jobText.loadingVisits} /> :
          <EmptyState icon="history" title={jobs.saved ? jobText.noSaved : jobText.noPast}
            message={jobs.saved ? jobText.reconnectEarlier : jobText.emptyHistory} />} />
      <ScreenFooter><Button size="large" testID="today-jobs" label={jobText.todayJobs} variant="secondary" icon="layers" onPress={back} /></ScreenFooter>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.white },
  content: { paddingHorizontal: 24, paddingVertical: 12, maxWidth: 720, width: '100%', alignSelf: 'center' },
  heading: { gap: 12, marginBottom: 21 },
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
