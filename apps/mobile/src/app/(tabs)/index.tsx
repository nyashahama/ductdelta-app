import { router } from 'expo-router';
import { useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { describeError, retryableRead } from '@/api/errors';
import { ActiveVisit } from '@/features/jobs/ActiveVisit';
import { issuePreview, jobLabel, nextVisit, visitReferences } from '@/features/jobs/day';
import { ProfileAvatar } from '@/features/me/ProfileAvatar';
import { JobRow, JobRowSkeleton } from '@/features/jobs/JobRow';
import { useNewJobDraft } from '@/features/jobs/useNewJobDraft';
import { useWorkday } from '@/features/jobs/Workday';
import { SyncBanner } from '@/features/sync/SyncBanner';
import { commonText, jobText, statusText, syncText } from '@/messages';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, Icon, IconButton, ListRow, palette, PressableScale, SegmentedControl, shadow, Tag, Text } from '@/ui';
import { captionShade, Photo } from '@/ui/Photo';
import { InlineConfirmation } from '@/ui/ToastProvider';
import { Wordmark } from '@/ui/Wordmark';
import { useWorkTime } from '@/ui/useWorkTime';

function VisitSummary({ compact, reference }: { compact: boolean; reference?: string }) {
  const { target, detail, current, repair, setOverview, resume, review } = useWorkday();
  const online = useOnline();
  if (!current || !target) return null;
  const issue = issuePreview(current.reported_fault);
  const name = detail?.asset?.site_name || issue || commonText.visit;
  if (target.kind === 'report') {
    return (
      <PressableScale accessibilityRole="button" testID="latest-report" onPress={resume} style={styles.saved}>
        <View style={styles.check}><Icon name="check" tint={palette.white} size={21} /></View>
        <View style={styles.copy}>
          <Text variant="headline" tone="verified">{jobText.closedVisit(name)}</Text>
          <Text variant="subhead" tone="verified">{commonText.viewServiceReport}</Text>
        </View>
        <Icon name="arrow-top-right" tint={color.verified.text} size={19} />
      </PressableScale>
    );
  }
  return (
    <View style={{ gap: 12 }}>
      <PressableScale testID={`job-${current.id}`} accessibilityRole="button" accessibilityLabel={[jobText.openVisitAt(name), reference].filter(Boolean).join('. ')}
        onPress={() => setOverview(false)} style={[styles.visit, compact && styles.compactVisit]}>
        <Photo kind="unit" backdrop style={StyleSheet.absoluteFill} />
        <View style={styles.onSite}><Tag label={repair ? commonText.repairDraft : statusText.inProgress} tone={repair ? 'brand' : 'verified'} icon={repair ? 'pencil-outline' : 'circle-medium'} /></View>
        <View style={styles.bottom}>
          <View pointerEvents="none" style={captionShade} />
          <View style={styles.copy}>
            <Text variant={compact ? 'title3' : 'title1'} tone="inverse" numberOfLines={3}>{name}</Text>
            {reference ? <Text variant="footnote" tone="inverse">{reference}</Text> : null}
            <Text variant="smallStrong" tone="inverse" numberOfLines={2}>{issue && issue !== name ? issue : statusText.active}</Text>
          </View>
          <View style={styles.jump}><Icon name="arrow-top-right" size={22} /></View>
        </View>
      </PressableScale>
      <Button size="large" block iconRight="arrow-right" label={repair ? commonText.resumeRepair : review ?? (online ? jobText.continueVisit : jobText.resumeOffline)} onPress={resume} />
    </View>
  );
}

function EmptyDay({ compact, saved, team }: { compact: boolean; saved: boolean; team: boolean }) {
  return (
    <View testID="jobs-empty" style={styles.first}>
      {!compact && <View style={styles.placeholder}>
        <View style={styles.icon}><Icon name="briefcase-outline" size={38} tint={color.action.primary} /></View>
      </View>}
      <Text variant={compact ? 'title2' : 'title1'}>{saved ? jobText.noSaved : team ? jobText.noTeam : jobText.noVisits}</Text>
      <Text tone="secondary">{saved ? jobText.reconnectAssignments : jobText.emptyHelp}</Text>
      <Button block label={jobText.createJob} size="large" onPress={() => router.push('/job/new')} />
    </View>
  );
}

export default function Jobs() {
  const clock = useWorkTime();
  const [atTop, setAtTop] = useState(true);
  const { data: draft } = useNewJobDraft('day');
  const { jobs, failed, retry, upcoming, details, history, current, target, detail, overview, scope, setScope, canSeeAll } = useWorkday();
  const { top } = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const compact = height < 700 || width < 360;
  const online = useOnline();
  if (!overview && target?.kind === 'session' && detail) {
    return <ActiveVisit key={target.id} job={detail} sessionId={target.id} />;
  }
  const references = visitReferences(upcoming, clock, { details });
  const items = target?.kind === 'session' ? upcoming.filter(j => j.id !== current?.id) : upcoming;
  const next = target?.kind === 'report' && scope === 'me' ? nextVisit(items) : undefined;
  const label = next && jobLabel(next, details.get(next.id), online);
  const nextReference = next && references.get(next.id);
  const hasVisits = upcoming.length > 0 || history.length > 0;
  const canBrowse = hasVisits || !!jobs.data || (!!jobs.error && retryableRead(jobs.error));
  const openHistory = () => router.push({ pathname: '/history', params: { scope } });
  const list = (
    <FlatList style={styles.root} windowSize={7} data={next ? items.filter(item => item.id !== next.id) : items} keyExtractor={job => job.id}
      onScroll={({ nativeEvent }) => setAtTop(nativeEvent.contentOffset.y <= 4)}
      scrollEventThrottle={80}
      contentContainerStyle={[styles.content, { paddingTop: 4, paddingHorizontal: width < 375 ? 16 : 24 }]}
      refreshControl={<RefreshControl refreshing={jobs.isRefetching} onRefresh={() => void jobs.refetch()} tintColor={color.action.primary} />}
      ListHeaderComponent={<View style={[styles.header, compact && { gap: 9 }]}>
        <View style={styles.tools}>
          <View style={styles.flex}>
            {atTop ? <InlineConfirmation><Wordmark /></InlineConfirmation> : <Wordmark />}
          </View>
          <PressableScale style={styles.status} accessibilityRole="button" accessibilityLabel={syncText.status} onPress={() => router.push('/sync')}>
            <Icon name={online ? 'cloud-outline' : 'wifi-off'} size={21} />
          </PressableScale>
          <PressableScale style={styles.person} accessibilityRole="button" accessibilityLabel={jobText.viewProfile} onPress={() => router.navigate('/me')}>
            <ProfileAvatar />
          </PressableScale>
        </View>
        <View style={styles.between}>
          <Text variant={width / fontScale < 250 ? 'display' : 'hero'} accessibilityRole="header">{commonText.today}</Text>
          <Text variant="smallStrong" tone="secondary">{clock.today}</Text>
        </View>
        {canSeeAll && <SegmentedControl testID="assigned" value={scope} onChange={setScope}
          options={[{ value: 'me', label: jobText.mine }, { value: 'anyone', label: jobText.everyone }]} />}
        <SyncBanner />
        {jobs.data?._offline && online && <Banner title={jobText.savedList} tone="info">
          {jobs.isFetching ? jobText.checkingUpdates : jobs.error ? describeError(jobs.error) : jobText.pullRefresh}
        </Banner>}
        {jobs.error && !jobs.data && <Banner title={jobText.loadFailed} tone="danger"
          action={<Button label={commonText.tryAgain} variant="ghost" onPress={() => void jobs.refetch()} />}>{describeError(jobs.error)}</Banner>}
        {failed && <Banner tone="danger" title={commonText.readFailed}
          action={<Button label={commonText.tryAgain} variant="ghost" onPress={retry} />}>{jobText.checkSpace}</Banner>}
        <VisitSummary compact={compact || width / fontScale < 300} reference={current && references.get(current.id)} />
        {jobs.isPending && !jobs.data && <><JobRowSkeleton /><JobRowSkeleton /></>}
        {canBrowse && <View style={styles.between}>
          <Text accessibilityRole="header" variant="title3">{!hasVisits ? commonText.jobs : !online ? jobText.savedJobs : items.length ? jobText.upNext : jobText.noMore}</Text>
          <View style={styles.find}>
            <IconButton icon="magnify" label={jobText.searchJobs} testID="find-job"
              onPress={() => router.push({ pathname: '/find-job', params: { scope } })} />
            <Button label={commonText.history} variant="quiet" testID="finished-jobs" onPress={openHistory} />
          </View>
        </View>}
        {draft && <ListRow icon="pencil-outline" title={jobText.finishNew} testID="resume-new-job"
          subtitle={issuePreview(draft.site?.name || draft.fault)} onPress={() => router.push('/job/new')} />}
        {jobs.data && !hasVisits && !failed && !draft && <EmptyDay compact={compact} saved={!online || !!jobs.data._offline} team={scope === 'anyone'} />}
        {next && label && <PressableScale style={[styles.next, compact && styles.compactVisit]} testID={`job-${next.id}`}
          onPress={() => router.push({ pathname: '/job/[id]', params: { id: next.id } })}
          accessibilityRole="button" accessibilityLabel={[jobText.nextVisit, label.title, nextReference, label.subtitle, label.state].filter(Boolean).join('. ')}>
          <Photo kind="site" backdrop style={StyleSheet.absoluteFill} />
          <View style={styles.onSite}><Tag label={label.state ?? jobText.nextVisit} tone="brand" /></View>
          <View style={styles.bottom}>
            <View pointerEvents="none" style={captionShade} />
            <View style={styles.copy}>
              <Text variant={compact ? 'title3' : 'title2'} tone="inverse" numberOfLines={3}>{label.title}</Text>
              {nextReference ? <Text variant="footnote" tone="inverse">{nextReference}</Text> : null}
              <Text variant="smallStrong" tone="inverse" numberOfLines={2}>{label.subtitle}</Text>
            </View>
            <View style={styles.jump}><Icon name="arrow-top-right" size={22} /></View>
          </View>
        </PressableScale>}
      </View>}
      renderItem={({ item }) => <JobRow job={item} detail={details.get(item.id)} reference={references.get(item.id)}
        onPress={() => router.push({ pathname: '/job/[id]', params: { id: item.id } })} />}
      ListFooterComponent={<View>
        {jobs.hasNextPage && <Button label={jobs.isFetchNextPageError ? jobText.retryMore : jobText.loadMore} variant="quiet"
          loading={jobs.isFetchingNextPage} onPress={() => void jobs.fetchNextPage()} />}
        {!online && <Button variant="quiet" label={jobText.savedPagesCodes} icon="book-open-outline" onPress={() => router.navigate('/library')} />}
      </View>}
    />
  );
  // The web refresh control inherits the list style. Inset their parent once.
  return <View style={[styles.root, { paddingTop: top }]}>{list}</View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.white },
  content: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingBottom: 18 },
  tools: { minHeight: 59, flexDirection: 'row', gap: 6, alignItems: 'center' },
  flex: { flex: 1 },
  header: { gap: 13 },
  find: { flexDirection: 'row', alignItems: 'center' },
  between: { minHeight: 48, flexDirection: 'row', columnGap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' },
  person: { height: 48, width: 48, alignItems: 'center', justifyContent: 'center' },
  status: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: color.bg.surface },
  copy: { flex: 1, gap: 4 },
  first: { gap: 14, paddingTop: 12 },
  placeholder: { minHeight: 154, borderRadius: 26, backgroundColor: color.info.bg, alignItems: 'center', justifyContent: 'center' },
  icon: { padding: 24, borderRadius: 26, backgroundColor: palette.white, ...shadow.raised },
  saved: { minHeight: 89, padding: 15, backgroundColor: color.verified.bg, borderRadius: 21, gap: 12, alignItems: 'center', flexDirection: 'row' },
  check: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: color.verified.text },
  compactVisit: { gap: 18, minHeight: 147, padding: 10 },
  visit: { minHeight: 221, padding: 14, gap: 58, borderRadius: 22, overflow: 'hidden', backgroundColor: color.offline.bg, justifyContent: 'space-between' },
  onSite: { zIndex: 1, alignSelf: 'flex-start', borderRadius: 17, backgroundColor: palette.white },
  bottom: { padding: 4, flexDirection: 'row', alignItems: 'center', gap: 12 },
  jump: { width: 48, height: 48, borderRadius: 24, backgroundColor: palette.white, alignItems: 'center', justifyContent: 'center' },
  next: { minHeight: 190, gap: 54, justifyContent: 'space-between', backgroundColor: color.offline.bg, borderRadius: 22, overflow: 'hidden', padding: 14, marginBottom: 4 },
});
