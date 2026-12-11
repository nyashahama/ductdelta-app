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
import { Banner, Button, color, EmptyState, LargeHeader, PressableScale, SegmentedControl, space, Text, Icon } from '@/ui';

type Row = { kind: 'section'; title: string } | { kind: 'finished' } | { kind: 'job'; job: JobListItem };

export default function Jobs() {
  const { user } = useSignedIn();
  const insets = useSafeAreaInsets();
  const canSeeAll = user.role !== 'tech';
  const [assigned, setAssigned] = useState<'me' | 'anyone'>('me');
  const [showFinished, setShowFinished] = useState(false);
  const jobs = useJobs(canSeeAll ? assigned : 'me');
  const outbox = useOutbox();
  const merged = useMergedJobs(jobs.data?.items, outbox);
  const inProgress = merged.filter((j) => j.status === 'in_progress');
  const open = merged.filter((j) => j.status === 'open');
  const done = merged.filter((j) => j.status === 'closed' || j.status === 'cancelled');
  const detailIds = useMemo(() => [...inProgress, ...open.slice(0, Math.max(0, 25 - inProgress.length)), ...done.slice(0, 5)].filter((j) => !j.local).map((j) => j.id), [inProgress, open, done]);
  const details = useJobDetails(detailIds);
  const detailById = useMemo(() => new Map(details.map((d, i) => [detailIds[i]!, d.data])), [details, detailIds]);
  useLibraryPrefetch(details.map((d) => d.data));

  const rows: Row[] = [];
  for (const [title, items] of [
    ['In progress', inProgress],
    ['Open jobs', open],
  ] as const) {
    if (items.length) {
      rows.push({ kind: 'section', title }, ...items.map((job) => ({ kind: 'job' as const, job })));
    }
  }

  if (done.length) {
    rows.push({ kind: 'finished' });
    if (showFinished) rows.push(...done.map((job) => ({ kind: 'job' as const, job })));
  }

  const header = (
    <View style={styles.header}>
      <LargeHeader title="Jobs" trailing={<Button label="New job" icon="plus" variant="secondary" onPress={() => router.push('/job/new')} testID="new-job" />} />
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
        style={styles.list}
        data={rows}
        keyExtractor={(row) => (row.kind === 'job' ? row.job.id : row.kind === 'section' ? row.title : 'finished')}
        ListHeaderComponent={header}
        contentContainerStyle={[styles.content, { paddingTop: insets.top + space.lg, paddingBottom: insets.bottom + space.xxl }]}
        renderItem={({ item }) => {
          if (item.kind === 'section') return <Text accessibilityRole="header" variant="headline" style={styles.section}>{item.title}</Text>;
          if (item.kind === 'finished') return (
            <PressableScale onPress={() => setShowFinished(!showFinished)} accessibilityRole="button" accessibilityState={{ expanded: showFinished }} style={styles.finished} testID="finished-jobs">
              <Text variant="bodyStrong" tone="secondary">{`Finished jobs (${done.length})`}</Text>
              <Icon name={showFinished ? 'chevron-up' : 'chevron-down'} size={20} tint={color.text.secondary} />
            </PressableScale>
          );
          return <JobRow job={item.job} detail={detailById.get(item.job.id)} onPress={() => router.push({ pathname: '/job/[id]', params: { id: item.job.id } })} />;
        }}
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
  list: { flex: 1 },
  section: { paddingTop: space.xxl, paddingBottom: space.md },
  finished: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, minHeight: 56, marginTop: space.lg },
  skeletons: { gap: space.md, paddingTop: space.xl },
});
