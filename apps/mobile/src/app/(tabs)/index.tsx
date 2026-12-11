import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { describeError } from '@/api/errors';
import { useSignedIn } from '@/auth/session';
import { JobRow, JobRowSkeleton } from '@/features/jobs/JobRow';
import { useJobDetails, useJobs, useLibraryPrefetch, useMergedJobs, type JobListItem } from '@/features/jobs/queries';
import { useOutbox } from '@/offline/useOutbox';
import { SyncBanner } from '@/features/sync/SyncBanner';
import { Banner, Button, color, EmptyState, palette, radius, SectionHeader, SegmentedControl, space, Text } from '@/ui';
import { longDate } from '@/ui/format';

type Row = { kind: 'section'; title: string } | { kind: 'job'; job: JobListItem };

export default function Jobs() {
  const { user } = useSignedIn();
  const insets = useSafeAreaInsets();
  const canSeeAll = user.role !== 'tech';
  const [assigned, setAssigned] = useState<'me' | 'anyone'>('me');
  const jobs = useJobs(canSeeAll ? assigned : 'me');
  const outbox = useOutbox();
  const merged = useMergedJobs(jobs.data?.items, outbox);
  const active = merged.filter((j) => j.status === 'open' || j.status === 'in_progress');
  const done = merged.filter((j) => j.status === 'closed' || j.status === 'cancelled');
  const detailIds = useMemo(() => [...active.slice(0, 25), ...done.slice(0, 5)].filter((j) => !j.local).map((j) => j.id), [active, done]);
  const details = useJobDetails(detailIds);
  const detailById = useMemo(() => new Map(details.map((d, i) => [detailIds[i]!, d.data])), [details, detailIds]);
  useLibraryPrefetch(details.map((d) => d.data));

  const rows: Row[] = [];
  if (active.length > 0) {
    rows.push({ kind: 'section', title: `Active · ${active.length}` }, ...active.map((job) => ({ kind: 'job' as const, job })));
  }
  if (done.length > 0) {
    rows.push({ kind: 'section', title: 'Recently closed' }, ...done.map((job) => ({ kind: 'job' as const, job })));
  }

  const header = (
    <View style={styles.header}>
      <View style={styles.masthead}>
        <Image source={require('../../../assets/rooftop-unit.svg')} contentFit="contain" style={styles.drawing} accessible={false} accessibilityLabel="" />
        <View style={styles.mastheadCopy}>
          <Text variant="footnote" style={styles.date}>{longDate()}</Text>
          <Text variant="display" tone="inverse" accessibilityRole="header">Jobs</Text>
          <Button label="New job" variant="secondary" icon="plus" onPress={() => router.push('/job/new')} testID="new-job" style={styles.newJob} />
        </View>
      </View>
      <SyncBanner />
      {canSeeAll ? (
        <SegmentedControl
          testID="assigned"
          value={assigned}
          onChange={setAssigned}
          options={[
            { value: 'me', label: 'Mine' },
            { value: 'anyone', label: 'Everyone' },
          ]}
        />
      ) : null}
      {jobs.data?._offline ? (
        <Banner tone="info" icon="cloud-off-outline" title="Showing the saved list">
          You are offline. New jobs you create still save on this phone.
        </Banner>
      ) : null}
      {jobs.error && !jobs.data ? (
        <Banner tone="danger" title="Could not load jobs" action={<Button label="Try again" variant="ghost" onPress={() => void jobs.refetch()} />}>
          {describeError(jobs.error)}
        </Banner>
      ) : null}
    </View>
  );

  return (
    <View style={styles.root}>
      <FlatList
        data={rows}
        keyExtractor={(row) => (row.kind === 'section' ? `s-${row.title}` : row.job.id)}
        ListHeaderComponent={header}
        contentContainerStyle={[styles.content, { paddingTop: insets.top + space.lg, paddingBottom: insets.bottom + space.huge }]}
        renderItem={({ item }) =>
          item.kind === 'section' ? (
            <SectionHeader title={item.title} />
          ) : (
            <JobRow job={item.job} detail={detailById.get(item.job.id)} onPress={() => router.push({ pathname: '/job/[id]', params: { id: item.job.id } })} />
          )
        }
        ListEmptyComponent={
          jobs.isPending ? (
            <View style={styles.skeletons}>
              <JobRowSkeleton />
              <JobRowSkeleton />
              <JobRowSkeleton />
            </View>
          ) : jobs.data ? (
            <EmptyState
              icon="clipboard-text-outline"
              title="No jobs assigned"
              message="Create one to start. You can identify the unit and diagnose it from here."
              actionLabel="New job"
              onAction={() => router.push('/job/new')}
              testID="jobs-empty"
            />
          ) : undefined
        }
        refreshControl={
          <RefreshControl refreshing={jobs.isRefetching} onRefresh={() => void jobs.refetch()} tintColor={color.action.primary} colors={[color.action.primary]} />
        }
        windowSize={7}
        initialNumToRender={8}
        removeClippedSubviews
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas },
  content: { paddingHorizontal: space.xl, width: '100%', maxWidth: 720, alignSelf: 'center' },
  header: { gap: space.lg, paddingBottom: space.xs },
  masthead: { backgroundColor: palette.green900, borderRadius: radius.card, overflow: 'hidden', padding: space.lg },
  drawing: { position: 'absolute', right: 0, top: 0, bottom: 0, width: '49%' },
  mastheadCopy: { width: '55%', alignItems: 'flex-start', gap: space.xs },
  date: { color: palette.green200 },
  newJob: { marginTop: space.sm },
  skeletons: { gap: space.md, paddingTop: space.xl },
});
