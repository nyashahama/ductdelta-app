import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { FlatList, Platform, StyleSheet, useWindowDimensions, View, type TextInputInstance } from 'react-native';

import { listJobs } from '@/api/endpoints';
import { describeError, recordUnavailable, retryableRead } from '@/api/errors';
import { equipmentSearchLimit } from '@/api/schemas';
import { useApi, useSignedIn } from '@/auth/session';
import { useSiteDrafts } from '@/features/assets/siteDraft';
import { distinctJobs, searchVisitDates, visitEquipment, workday } from '@/features/jobs/day';
import { JobRow } from '@/features/jobs/JobRow';
import { saveJobPage } from '@/features/jobs/jobPage';
import { savedVisits, visitResults } from '@/features/jobs/jobSearch';
import { useListedJob } from '@/features/jobs/queries';
import type { JobListItem } from '@/features/jobs/queuedJobs';
import { StorageUnavailable } from '@/features/RecordUnavailable';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { useListAccess } from '@/offline/useListAccess';
import { useOutboxRows } from '@/offline/useOutbox';
import { Banner, Button, color, EmptyState, Loading, space, Text } from '@/ui';
import { equipmentName } from '@/ui/format';
import { TopBar } from '@/ui/TopBar';
import { ResultsHeading, SearchField } from '@/ui/SearchField';
import { useDebounced } from '@/ui/useDebounced';
import { useWorkTime } from '@/ui/useWorkTime';

function Match({ job, term, date }: { job: JobListItem; term: string; date: string }) {
  const detail = useListedJob(job);
  if (recordUnavailable(detail.error)) return null;
  const unit = visitEquipment(job, detail.data);
  const model = equipmentName(unit);
  const matchedModel = model?.toLowerCase().includes(term.toLowerCase()) ? model : null;
  const context = [matchedModel, unit?.serial, unit?.site_address || job.draftAddress, job.external_ref]
    .filter(Boolean).join(' · ');
  const timed = date.includes(':');
  const reference = [context, timed ? date : date.replaceAll(' ', '\u00a0')].filter(Boolean).join(timed ? '\n' : ' · ');
  return <JobRow job={job} detail={detail.data} reference={reference}
    onPress={() => router.push({ pathname: '/job/[id]', params: { id: job.id } })} />;
}

export default function FindJob() {
  const params = useLocalSearchParams<{ scope?: string }>();
  const { user } = useSignedIn();
  const clock = useWorkTime();
  const { width, fontScale } = useWindowDimensions();
  const compact = width / fontScale < 300;
  const scope = params.scope === 'anyone' && user.role !== 'tech' ? 'anyone' : 'me';
  const { store, cache } = useData();
  const client = useQueryClient();
  const api = useApi();
  const online = useOnline();
  const [search, setSearch] = useState('');
  const input = useRef<TextInputInstance>(null);
  const term = useDebounced(search.trim(), 250);
  const settled = search.trim() === term;
  const local = useOutboxRows();
  const sites = useSiteDrafts();
  const saved = useQuery({
    queryKey: ['saved-visits', user.id, scope], queryFn: () => savedVisits(store, user, scope),
    staleTime: 0, gcTime: 0, retry: false,
  });
  const access = useListAccess(['job-search', scope, term.toLowerCase()]);
  const lookup = useInfiniteQuery({
    queryKey: ['job-search', user.id, scope, term],
    // Repeating a search after dispatch changes a job must check the live list.
    enabled: settled && !!term && online,
    staleTime: 0, gcTime: 0,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const startedAt = Date.now();
      const request = () => listJobs(api, { assigned: scope, cursor: pageParam, q: term }, signal);
      const page = await (pageParam ? request() : access.read(signal, request));
      return saveJobPage(cache, client, { scope, term }, page, startedAt, signal);
    },
    getNextPageParam: page => page.next_cursor || undefined,
    retry: false,
  });
  const delayedTerm = useDebounced(term, 400);
  const checking = !access.refusal && online && !!term && term === delayedTerm && lookup.isPending;
  const offline = !access.refusal && (!online || (lookup.isError && !lookup.isFetchNextPageError && retryableRead(lookup.error)));
  // The previous results are hidden while typing. Avoid scanning a year of saved visits on every key.
  let matches: JobListItem[] = [];
  if (settled && term && !access.refusal) {
    const remote = offline || checking ? undefined : distinctJobs(lookup.data?.pages ?? []);
    matches = visitResults(term, remote, saved.data ?? [], local.rows, sites.data ?? {});
  }
  const showingMatches = checking && !!matches.length;
  const loading = !settled || !local.loaded ||
    (offline ? saved.isPending : !!term && lookup.isPending && !showingMatches);
  const count = `${matches.length}${lookup.hasNextPage ? '+' : ''}`;
  const matchLabel = matches.length === 1 && !lookup.hasNextPage ? '1 matching job' : count + ' matching jobs';
  if (local.failed) return <StorageUnavailable retry={local.retry} />;
  if (offline && saved.isError) return <StorageUnavailable retry={() => void saved.refetch()} />;

  const failed = settled && (!!access.refusal || (!offline && lookup.isError && !lookup.isFetchNextPageError));
  const { upcoming, history } = workday(matches);
  const results = loading || failed ? [] : [...upcoming, ...history];
  const dates = searchVisitDates(results, clock);
  return (
    <View style={styles.root}>
      <TopBar title={scope === 'anyone' ? 'Search team jobs' : 'Search jobs'} />
      <View style={styles.content}>
        <SearchField input={input} label="Search jobs" placeholder={width / fontScale < 320 ? 'Site or serial' : 'Site, work order or fault'} testID="job-search"
          autoFocus value={search} maxLength={equipmentSearchLimit} onChange={setSearch} />
        <FlatList data={results} keyExtractor={item => item.id}
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'} keyboardShouldPersistTaps="handled" initialNumToRender={6} windowSize={7} contentContainerStyle={[styles.list, compact && styles.compactList]}
          ListHeaderComponent={<>
            {!offline && !failed && !loading && matches.length > 0 && <ResultsHeading variant="subhead" tone="secondary"
              title={showingMatches ? 'Searching saved jobs' : matchLabel} checking={showingMatches} />}
            {offline && !online && <ResultsHeading title="Offline · Saved jobs" variant="subhead" tone="secondary" checking={false} />}
            {offline && online && <Banner tone="offline" title="Searching saved jobs"
              action={<Button label="Try again" variant="secondary" onPress={() => void lookup.refetch()} />}>
              Only visits saved on this phone are available.
            </Banner>}
            {settled && access.refusal && lookup.isFetching ? <Loading label="Checking access" /> :
              failed && <Banner tone="danger" title="Could not search jobs"
                action={online ? <Button label="Try again" variant="ghost" onPress={() => void lookup.refetch()} /> : undefined}>
                {describeError(access.refusal ?? lookup.error)}
              </Banner>}
          </>}
          ListEmptyComponent={failed ? undefined : loading ? <Loading label="Searching jobs" /> : !term ?
            <Text tone="secondary">Find current and past visits by site, address, work order, fault, make, model or serial number.</Text> :
            <EmptyState icon="magnify" title="No matching jobs" message={offline ? 'Try another search or reconnect to search all jobs.' : 'Try a shorter name or part of the serial number.'} />}
          ListFooterComponent={!offline && !failed && !loading && lookup.hasNextPage ?
            <Button label={lookup.isFetchNextPageError ? 'Retry loading more jobs' : 'Load more jobs'} variant="quiet"
              loading={lookup.isFetchingNextPage} onPress={() => void lookup.fetchNextPage()} /> : undefined}
          renderItem={({ item }) => <Match job={item} term={term} date={dates.get(item.id)!} />} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas },
  content: { flex: 1, width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: space.xl, paddingTop: space.xs },
  compactList: { paddingTop: space.sm, gap: space.xs },
  list: { paddingTop: space.lg, paddingBottom: space.xxxl, gap: space.sm },
});
