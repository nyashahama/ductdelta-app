import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Platform, ScrollView, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent, type TextInputInstance } from 'react-native';

import { ContractError, describeError, retryableRead } from '@/api/errors';
import { searchLibrary, searchModels } from '@/api/endpoints';
import { equipmentSearchLimit, type EquipmentModel, type Page } from '@/api/schemas';
import { useApi } from '@/auth/session';
import type { useLibraryPrefetch } from '@/features/jobs/queries';
import type { SavedPageSummary } from '@/offline/cache';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { useListAccess } from '@/offline/useListAccess';
import { Banner, Button, Chip, color, EmptyState, Icon, IconButton, type IconName, LargeHeader, Loading, PressableScale, Screen, Sheet, space, Tag, Text, TextField, type } from '@/ui';
import { Photo } from '@/ui/Photo';
import { ResultsHeading, SearchField } from '@/ui/SearchField';
import { useDebounced } from '@/ui/useDebounced';
import { useKeyboardOpen } from '@/ui/useKeyboardOpen';

import { ManualHelp } from './ManualHelp';
import { groupManuals, ManualTools, SavedManualFilter, type ManualChoice } from './ManualTools';
import { PageTypeFilter, pageTypeLabels } from './PageTypeFilter';
import { FaultCodeRow, openPage, ReferenceRow, useCompactReferences } from './ReferenceRows';
import { savedMatches, type SavedMatch } from './savedMatches';
import { useSavedPageCount } from './savedPages';

type Model = { id: string; label: string };

function referenceIcon(kind: string): IconName {
  if (kind === 'fault_table') return 'alert-outline';
  if (kind === 'spec') return 'gauge';
  if (kind === 'parts') return 'layers-outline';
  return 'book-open-outline';
}

// On web, hiding the stack screen during a scroll can leave FlatList at
// row zero while the browser retains the real offset. Remeasure there when
// the list becomes visible again, without moving it or mounting every row.
const restoreList = Platform.OS === 'web' ? ({ nativeEvent }: LayoutChangeEvent) => {
  if (!nativeEvent.layout.height || !('target' in nativeEvent)) return;
  const node = nativeEvent.target;
  if (node instanceof HTMLElement && node.scrollTop) node.dispatchEvent(new Event('scroll'));
} : undefined;

type LibraryProps = {
  savedOnly?: boolean;
  todaysModels?: Model[];
  fixedModel?: Model;
  download?: ReturnType<typeof useLibraryPrefetch>[number];
};

export function LibraryContent({ savedOnly, todaysModels = [], fixedModel, download }: LibraryProps) {
  const api = useApi();
  const { cache } = useData();
  const online = useOnline();
  const client = useQueryClient();
  const input = useRef<TextInputInstance>(null);
  const list = useRef<FlatList<SavedPageSummary | SavedMatch>>(null);
  const compact = useCompactReferences();
  const { width, fontScale } = useWindowDimensions();
  const narrow = width / fontScale < 370;
  const [book, setBook] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<Page['kind'] | null>(null);
  const [manual, setManual] = useState<ManualChoice | null>(null);
  const [selection, setSelection] = useState<Model | null>(null);
  function setModel(value: Model | null) {
    setManual(null);
    setSelection(value);
  }
  const model = fixedModel ?? selection;
  const [picking, setPicking] = useState(false);
  const [searchingView, setSearchingView] = useState(false);
  const typing = useKeyboardOpen() && searchingView && !picking;
  const brief = typing || compact;
  const heading = brief ? 'footnote' : narrow ? 'bodyStrong' : 'title3';
  const term = useDebounced(q.trim(), 300);
  const settled = q.trim() === term;
  const liveSearch = online && !savedOnly && !manual;

  useFocusEffect(useCallback(() => {
    void client.invalidateQueries({ queryKey: ['library-saved'] });
  }, [client]));

  const visitModel = todaysModels[0];
  const quickModels = !typing && (!online || searchingView) ? todaysModels : [];
  const browseModel = model ?? (savedOnly || q.trim() ? undefined : visitModel);
  const references = useQuery({
    queryKey: ['library-saved', browseModel?.id ?? null],
    queryFn: () => cache.listSavedPages(browseModel?.id),
  });
  const pages = references.data ?? [];
  const manuals = useMemo(() => groupManuals(references.data ?? []), [references.data]);
  const current = manuals.find(item => item.id === book) ?? manuals[0];
  const manualPages = current?.pages ?? [];
  const first = manualPages[0];
  const preview = !savedOnly && !searchingView && !model;
  const showCover = !savedOnly && !searchingView;
  // The preview can be empty even when manuals from other visits are on this phone.
  const scoped = !fixedModel && !!browseModel && showCover;
  const total = useSavedPageCount(scoped);
  const moreSaved = (preview && pages.length > 3) || (scoped && (total.data ?? 0) > pages.length);

  const textOnly = manualPages.some(page => !page.has_scan);
  const savedLabel = textOnly ? 'Text saved' : 'Saved';
  // With a single model chip the cover can share its label. With several
  // unselected chips keep the model name next to its manual.
  const sharedLabel = compact && (!!model || quickModels.length === 1);
  const full = download?.data === 'full';
  const incomplete = download?.data === 'partial' || full ||
    (Platform.OS !== 'web' && download?.data === 'saved' && pages.some(page => !page.has_scan));

  const access = useListAccess(['library', term.toLowerCase(), model?.id ?? null, kind]);
  const refusal = !manual && !savedOnly ? access.refusal : undefined;
  const onlineResults = useQuery({
    queryKey: ['library', term, model?.id ?? null, kind],
    enabled: settled && liveSearch && term.length >= 2,
    queryFn: ({ signal }) => access.read(signal, () => searchLibrary(api, term, model?.id, kind, signal)),
    staleTime: refusal ? 0 : 60_000,
  });
  const fallback = !refusal && liveSearch && term.length >= 2 && onlineResults.isError && retryableRead(onlineResults.error);
  const delayedTerm = useDebounced(term, 400);
  const checking = !refusal && liveSearch && term.length >= 2 && term === delayedTerm && onlineResults.isPending;
  const savedResults = useInfiniteQuery({
    queryKey: ['library-offline', term, model?.id ?? null, kind, manual?.id ?? null],
    enabled: settled && !refusal && (!liveSearch || fallback || checking) && term.length >= 1,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => cache.searchOffline(term, model?.id, kind, {
      documentId: manual?.id, offset: pageParam,
    }),
    getNextPageParam: batch => batch.next,
    select: savedMatches,
  });

  // A saved match is useful while the request runs. A local miss cannot
  // rule out an online result, so keep searching until the server replies.
  const searchSaved = !refusal && (!liveSearch || fallback || (checking && !!savedResults.data?.length));
  const onlineMatches = settled && !refusal && !searchSaved && onlineResults.isSuccess && term.length >= 2 ? onlineResults.data : undefined;
  const offlineMatches = settled && searchSaved && term ? savedResults.data : undefined;
  const resultCount = onlineMatches
    ? onlineMatches.fault_codes.length + onlineMatches.parts.length + onlineMatches.hits.length
    : offlineMatches?.length;
  const more = !!offlineMatches && savedResults.hasNextPage;
  const activeSearch = searchSaved ? savedResults : onlineResults;
  const failure = settled && (refusal ?? activeSearch.error);
  const unverifiedModel = model && liveSearch && failure instanceof ContractError;
  const showManualFilter = !!manual || manuals.length > 1;
  const stackFilters = showManualFilter || compact || (!!kind && narrow);

  // On web the list estimates the height of unmounted rows. A jump to
  // the footer can then move Clear search during the press. Measure the
  // matches already requested, keeping the full manual virtualized.
  const initialRows = Platform.OS === 'web' && offlineMatches?.length ? offlineMatches.length : 8;

  function showSearch() {
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }

  function leaveSearch() {
    input.current?.blur();
    showSearch();
    setSearchingView(false);
    setManual(null);
    setKind(null);
    setQ('');
  }

  const header = (
    <View style={[styles.content, compact && styles.tightContent]}>
      {typing ? null : fixedModel ? (
        <Text variant="title2" accessibilityRole="header" testID="manual-model">{fixedModel.label}</Text>
      ) : searchingView || savedOnly ? (
        <View style={styles.searchHeader}>
          <IconButton icon="arrow-left" label="Back to library" onPress={() => savedOnly ? router.setParams({ saved: '' }) : leaveSearch()} />
          <Text accessibilityRole="header" variant="bodyStrong" align="center" style={styles.flex}>{savedOnly ? 'Saved pages' : 'Search'}</Text>
          <View style={styles.trailing}>
            {online ? <IconButton icon="tune-variant" label="Filter by model" onPress={() => setPicking(true)} testID="model-filter" /> : null}
          </View>
        </View>
      ) : (
        <LargeHeader
          title="Library"
          trailing={online ? (
            <View style={styles.filterCircle}>
              <IconButton icon="tune-variant" label="Filter by model" onPress={() => setPicking(true)} testID="model-filter" />
            </View>
          ) : (
            <View style={styles.offline}>
              <Tag tone="dark" label="Offline" icon={compact ? undefined : 'cloud-off-outline'} />
            </View>
          )}
        />
      )}
      <SearchField input={input} label="Search" testID="library-search" value={q}
        placeholder={narrow ? (compact ? 'Search' : 'Search manuals') : savedOnly ? 'Search saved pages' : 'Search codes, parts or symptoms'}
        onFocus={() => setSearchingView(true)} onChange={value => {
          setQ(value);
          if (!value.trim()) { setKind(null); setManual(null); }
          setSearchingView(true);
        }} />
      {typing && (model || kind || manual) ? (
        <Text variant="footnote" tone="secondary" numberOfLines={2}>{[model?.label, manual?.title, kind && pageTypeLabels[kind]].filter(Boolean).join(' · ')}</Text>
      ) : !fixedModel && (model || quickModels.length > 0) ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters} keyboardShouldPersistTaps="handled">
          {model ? <Chip label={model.label} icon="close" selected onPress={() => setModel(null)} /> : null}
          {quickModels.filter((item) => item.id !== model?.id).map((item) => (
            <Chip key={item.id} label={item.label} onPress={() => setModel(item)} />
          ))}
        </ScrollView>
      ) : null}
      {!online && !savedOnly && (fixedModel || searchingView) && !q.trim() && first ? (
        <Banner tone="offline" icon="cloud-off-outline">Saved pages only</Banner>
      ) : null}

      {online && download?.isError && !q.trim() ? (
        <View>
          <Banner tone="info" title="Manual download failed">
            {first ? 'These saved pages may be out of date.' : 'You can still search online. Retry to keep a copy on this phone.'}
          </Banner>
          {retryableRead(download.error) ? (
            <Button label="Retry download" variant="quiet" icon="refresh" loading={download.isFetching} onPress={() => void download.refetch()} />
          ) : null}
        </View>
      ) : null}
      {online && download && !download.isError && incomplete && !q.trim() ? (
        <View>
          <Banner tone="info" title={full ? 'Offline storage for manuals is full' : 'Some diagrams need a connection'}>
            {full ? 'Text is saved. This phone keeps diagrams for open jobs. View the rest online.' : 'Page text is saved. Retry to save the missing diagrams on this phone.'}
          </Banner>
          <Button label="Retry download" variant="quiet" icon="refresh" loading={download.isFetching} onPress={() => void download.refetch()} />
        </View>
      ) : null}
      {q.trim() ? (
        <View style={brief ? styles.briefResults : styles.results}>
          {settled && fallback ? (
            <View>
              <Banner tone="info" title="Online search unavailable">Showing results from saved pages on this phone.</Banner>
              <Button label="Retry online search" variant="quiet" icon="refresh" loading={onlineResults.isFetching} onPress={() => void onlineResults.refetch()} />
            </View>
          ) : null}
          {refusal && onlineResults.isFetching && settled ? <Loading label="Checking access" /> :
            (activeSearch.isFetching && !savedResults.isFetchingNextPage) || !settled ? <ActivityIndicator color={color.action.primary} accessibilityLabel="Searching manuals" /> : null}
          {!activeSearch.isFetching && liveSearch && term.length === 1 && settled ? <Text variant="footnote" tone="secondary">Enter at least two characters to search.</Text> : null}
          {failure && !(refusal && onlineResults.isFetching) && !(searchSaved && savedResults.isFetchNextPageError) ? (
            <Banner tone="danger" action={(refusal || unverifiedModel) && online ? (
              <Button label="Retry online search" variant="quiet" onPress={() => void onlineResults.refetch()} />
            ) : undefined}>
              {unverifiedModel ? 'Could not verify the manual for this model. If this continues, ask your lead.' : describeError(failure)}
            </Banner>
          ) : null}
          {resultCount || ((kind || showManualFilter) && !typing) ? (
            <View style={stackFilters || typing ? styles.filters : styles.resultsRow}>
              {/* Keep both filters on their own row. A percentage flex basis
                  inside Android's list header can squeeze the count to one letter. */}
              {resultCount ? (
                <View style={[styles.count, !typing && !stackFilters && {
                  minWidth: 116 * fontScale,
                  minHeight: 2 * type[heading].lineHeight * fontScale,
                }]}>
                  <ResultsHeading variant={heading} checking={checking}
                    title={`${resultCount}${more ? '+' : ''} ${searchSaved ? 'saved ' : ''}${resultCount === 1 ? 'match' : 'matches'}`} />
                </View>
              ) : null}
              {!typing && (
                <View style={styles.resultsRow}>
                  <PageTypeFilter kind={kind} onChange={setKind} />
                  {showManualFilter && <SavedManualFilter manuals={manuals} selected={manual} onChange={setManual} />}
                </View>
              )}
            </View>
          ) : null}
          {resultCount === 0 ? (
            <EmptyState compact={narrow || typing} icon="magnify" title={searchSaved ? 'No saved matches' : 'No matching pages'}
              message={kind ? `No results for “${term}” in ${pageTypeLabels[kind].toLowerCase()}.` :
                `No results for “${term}”. ${model && !fixedModel ? 'Check your search or clear the model filter.' : 'Check the code or try different words.'}`}
              actionLabel={kind ? 'Show all page types' : undefined} onAction={() => { setKind(null); showSearch(); }} />
          ) : null}
          {resultCount === 0 && onlineMatches && !kind ? <ManualHelp /> : null}
          {onlineMatches?.fault_codes.map((code) => <FaultCodeRow compact={compact} brief={typing} key={code.id} code={code} />)}
          {onlineMatches?.parts.map((part) => (
            <ReferenceRow compact={compact} key={part.id} id={part.page_id} label={part.part_number} number={part.page_number} source={part.document_title} detail={part.description} icon="layers-outline" />
          ))}
          {onlineMatches?.hits.map((page) => (
            <ReferenceRow compact={compact} key={page.page_id} id={page.page_id} label={page.document_title} number={page.number} detail={page.snippet} icon={referenceIcon(page.kind)} />
          ))}
        </View>
      ) : first && current ? (
        <View style={!narrow && styles.browse}>
          {showCover ? (
            <>
              {!sharedLabel ? (
                <View style={[styles.eyebrow, narrow && styles.tightEyebrow]}>
                  <Text variant="footnote" tone="secondary" style={[styles.mono, styles.modelLabel]}>{fixedModel ? 'SERVICE MANUAL' : browseModel?.label.toUpperCase() ?? 'MANUALS'}</Text>
                  <Icon name={textOnly ? 'text-box-outline' : 'check-all'} size={17} tint={textOnly ? color.text.secondary : color.verified.text} />
                  <Text variant="footnote" tone={textOnly ? 'secondary' : 'verified'}>{savedLabel}</Text>
                </View>
              ) : null}
              <PressableScale accessibilityRole="button" accessibilityLabel={`Open ${first.document_title}`}
                accessibilityHint={sharedLabel ? savedLabel : undefined} depth={0.985} onPress={() => openPage(first.id)}
                style={[styles.cover, compact && styles.tightCover]}>
                <View style={[styles.coverCopy, compact && styles.tightCopy]}>
                  <View style={styles.coverMeta}>
                    <Text variant="footnote" style={[styles.mono, styles.onDark]}>{`${manualPages.length} ${manualPages.length === 1 ? 'PAGE' : 'PAGES'}`}</Text>
                    {sharedLabel ? <Text variant="footnote" style={styles.onDark}>{savedLabel}</Text> : null}
                  </View>
                  <Text variant={compact ? 'headline' : 'title2'} tone="inverse">{first.document_title}</Text>
                  <View style={[styles.coverLink, compact && styles.tightLink]}>
                    <Text variant="subhead" tone="inverse" style={styles.openLabel}>Open manual</Text>
                    <Icon name="arrow-top-right" size={17} tint="#91F5D0" />
                  </View>
                </View>
                {!compact ? <Photo kind="unit" style={narrow ? styles.compactPhoto : styles.coverPhoto} /> : null}
              </PressableScale>
            </>
          ) : null}
          <ManualTools manuals={manuals} current={current} onChoose={setBook} />
          <Text variant="title3" accessibilityRole="header">{preview && visitModel ? 'For this visit' : 'Available offline'}</Text>
          {!showCover ? <Text variant="subhead" tone="secondary">{current.title}</Text> : null}
        </View>
      ) : references.isPending || (online && download?.isFetching) ? (
        <ActivityIndicator color={color.action.primary} accessibilityLabel="Loading manual pages" />
      ) : online && download?.isError ? null : references.error ? (
        <Banner tone="danger">{describeError(references.error)}</Banner>
      ) : !online ? (
        <Banner tone="offline" title={browseModel ? 'No saved pages for this model' : 'No saved pages'}>
          Reconnect to check for manuals.
        </Banner>
      ) : (
        <>
          <EmptyState
            compact={narrow}
            icon="book-search-outline"
            title={savedOnly ? 'No saved pages' : 'Search your manuals'}
            message={savedOnly ? 'Pages from the units on your jobs appear here when saved to this phone.' : 'Try a fault code, a part number or a symptom.'}
          />
          {!savedOnly && <ManualHelp />}
        </>
      )}
    </View>
  );

  return (
    <Screen scroll={false} contentStyle={styles.frame} topInset={!fixedModel}>
      <FlatList<SavedPageSummary | SavedMatch>
        ref={list}
        data={q.trim() ? offlineMatches ?? [] : preview ? manualPages.slice(0, 3) : manualPages}
        keyExtractor={item => item.id}
        onLayout={restoreList}
        initialNumToRender={initialRows}
        windowSize={3}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        keyboardDismissMode={Platform.OS === 'web' ? 'none' : 'on-drag'}
        ListHeaderComponent={header}
        renderItem={({ item }) => {
          if ('code' in item) return <FaultCodeRow compact={compact} brief={typing} code={item.code} />;
          if ('hit' in item) return (
            <>
              {item.heading && <Text variant="title3" style={styles.pagesHeading}>Saved pages</Text>}
              <ReferenceRow compact={compact} id={item.id} label={item.hit.document_title} number={item.hit.number}
                detail={item.hit.snippet} icon="book-open-outline" />
            </>
          );
          const label = item.kind === 'other' ? item.document_title : pageTypeLabels[item.kind];
          const noScan = Platform.OS !== 'web' && !item.has_scan;
          const document = manuals.length > 1 && label !== item.document_title ? `, ${item.document_title}` : '';
          return (
            <ReferenceRow compact={compact} id={item.id} label={label} number={item.number} icon={referenceIcon(item.kind)}
              accessibilityLabel={`${label}, page ${item.number}${document}${noScan ? ', text only offline' : ''}`}
              detail={noScan ? 'Text only offline' : undefined} />
          );
        }}
        ListFooterComponent={q.trim() ? (
          <View style={styles.results}>
            {more && (
              <Button label={savedResults.isFetchNextPageError ? 'Retry more matches' : 'More saved matches'} variant="secondary"
                block disabled={savedResults.isFetching} loading={savedResults.isFetchingNextPage}
                onPress={() => void savedResults.fetchNextPage({ cancelRefetch: false })} />
            )}
            {online && !fixedModel ? <Button label="Change model" variant="secondary" block onPress={() => setPicking(true)} /> : null}
            <Button label="Clear search" variant="quiet" block onPress={leaveSearch} />
          </View>
        ) : moreSaved ? (
          <Button label="View saved pages" variant="quiet" block onPress={() => router.setParams({ saved: '1' })} />
        ) : undefined}
      />
      <ModelSheet visible={picking} onClose={() => setPicking(false)} onPick={(item) => setModel({ id: item.id, label: `${item.manufacturer} ${item.family}` })} />
    </Screen>
  );
}

function ModelSheet({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (model: EquipmentModel) => void }) {
  const api = useApi();
  const online = useOnline();
  const [q, setQ] = useState('');
  const field = useRef<TextInputInstance>(null);
  const text = q.trim();
  const term = useDebounced(text, 250);
  const settled = term === text;
  const models = useQuery({
    queryKey: ['models', term],
    enabled: visible && online && settled && !!term,
    queryFn: ({ signal }) => searchModels(api, term, signal),
    staleTime: 5 * 60_000,
  });
  return (
    <Sheet visible={visible} onClose={onClose} focusOnShow={field} title="Filter by model">
      <TextField ref={field} label="Model" value={q} maxLength={equipmentSearchLimit} onChangeText={setQ} placeholder="Search by manufacturer or model" autoCorrect={false} />
      {!online ? (
        <Text variant="callout" tone="secondary">Model search needs a connection.</Text>
      ) : !text ? null : !settled || models.isFetching ? (
        <ActivityIndicator color={color.action.primary} accessibilityLabel="Finding models" />
      ) : models.error ? (
        <Banner tone="danger" action={retryableRead(models.error)
          ? <Button label="Try again" variant="ghost" onPress={() => void models.refetch()} /> : undefined}>
          {describeError(models.error)}
        </Banner>
      ) : models.data?.items.length === 0 ? (
        <Text tone="secondary">No matching models.</Text>
      ) : (
        models.data?.items.map((item) => (
          <PressableScale key={item.id} depth={0.985} onPress={() => { onPick(item); onClose(); }} accessibilityRole="button" style={styles.modelRow}>
            <View style={styles.thumbnail}><Icon name="layers-outline" size={21} tint={color.action.primary} /></View>
            <View style={styles.flex}>
              <Text variant="bodyStrong">{`${item.manufacturer} ${item.family}`}</Text>
              <Text variant="footnote" tone="secondary">{item.kind.replaceAll('_', ' ')}</Text>
            </View>
          </PressableScale>
        ))
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  frame: { paddingHorizontal: 0, gap: 0 },
  list: { paddingHorizontal: space.xxl, paddingBottom: space.xxxl },
  content: { gap: space.md },
  tightContent: { gap: space.sm },
  flex: { flex: 1 },
  offline: { alignSelf: 'center' },
  filterCircle: { borderRadius: 24, backgroundColor: color.bg.surface, alignSelf: 'center' },
  searchHeader: { flexDirection: 'row', alignItems: 'center', marginHorizontal: -space.md },
  trailing: { width: 48 },
  filters: { gap: space.sm },
  resultsRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm },
  pagesHeading: { marginTop: space.md, marginBottom: space.xs },
  count: { flexGrow: 1, justifyContent: 'center' },
  briefResults: { gap: space.xs, paddingBottom: space.xs },
  results: { gap: space.md, paddingVertical: space.md },
  browse: { paddingTop: space.md },
  eyebrow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: space.md, minHeight: 26 },
  tightEyebrow: { minHeight: 22, marginBottom: space.sm },
  modelLabel: { flex: 1 },
  mono: { fontFamily: 'GeistMono-500', fontWeight: 'normal', letterSpacing: 0.45 },
  cover: { flexDirection: 'row', minHeight: 143, backgroundColor: color.offline.bg, borderRadius: 19, overflow: 'hidden', marginBottom: 18 },
  tightCover: { minHeight: 124, marginBottom: space.sm },
  coverMeta: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: space.sm },
  coverCopy: { flex: 11, padding: 17, gap: 5 },
  tightCopy: { padding: space.md, gap: space.xs },
  tightLink: { paddingTop: 0 },
  coverPhoto: { flex: 10 },
  compactPhoto: { flex: 5 },
  openLabel: { flexShrink: 1 },
  coverLink: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 'auto', paddingTop: space.md },
  onDark: { color: '#C6D0E2' },
  thumbnail: { width: 43, height: 43, borderRadius: 13, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  modelRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56 },
});
