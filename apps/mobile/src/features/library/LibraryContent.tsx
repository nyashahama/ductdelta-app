import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Platform, ScrollView, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent, type TextInputInstance } from 'react-native';

import { ContractError, describeError, retryableRead } from '@/api/errors';
import { hasCompanyManuals, searchLibrary, searchModels } from '@/api/endpoints';
import { equipmentSearchLimit, type EquipmentModel, type Page } from '@/api/schemas';
import { useApi } from '@/auth/session';
import type { useLibraryPrefetch } from '@/features/jobs/queries';
import { commonText, libraryText } from '@/messages';
import { snippet, type SavedMatches, type SavedPageSummary } from '@/offline/cache';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { useListAccess } from '@/offline/useListAccess';
import { Banner, Button, Chip, color, EmptyState, Icon, IconButton, type IconName, LargeHeader, Loading, PressableScale, Screen, Sheet, space, Tag, Text, TextField, type } from '@/ui';
import { ResultsHeading, SearchField } from '@/ui/SearchField';
import { useDebounced } from '@/ui/useDebounced';
import { useKeyboardOpen } from '@/ui/useKeyboardOpen';

import { ManualHelp } from './ManualHelp';
import { groupManuals, ManualTools, SavedManualFilter, type ManualChoice } from './ManualTools';
import { availableMatches } from './pageAccess';
import { PageTypeFilter, pageTypeLabels } from './PageTypeFilter';
import { FaultCodeRow, openPage, PartRow, ReferenceRow, useCompactReferences } from './ReferenceRows';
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

function downloadNotice(download: LibraryProps['download'], pages: SavedPageSummary[]) {
  const status = download?.data;
  if (status === 'withdrawn') return { title: libraryText.withdrawn, message: libraryText.retryPages };
  if (status === 'full') return { title: libraryText.full, message: libraryText.diagramsFull };
  if (status === 'partial' || (status === 'saved' && Platform.OS !== 'web' && pages.some(page => !page.has_scan))) {
    return { title: libraryText.diagramsOnline, message: libraryText.retryDiagrams };
  }
}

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
  const hasQuery = term.length > 0;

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
  const savedLabel = textOnly ? libraryText.textSaved : libraryText.saved;
  // With a single model chip the cover can share its label. With several
  // unselected chips keep the model name next to its manual.
  const sharedLabel = compact && (!!model || quickModels.length === 1);
  const incomplete = downloadNotice(download, pages);

  const access = useListAccess(['library', term.toLowerCase(), model?.id ?? null, kind]);
  const refusal = !manual && !savedOnly ? access.refusal : undefined;
  const onlineResults = useQuery({
    queryKey: ['library', term, model?.id ?? null, kind],
    enabled: settled && liveSearch && hasQuery,
    queryFn: ({ signal }) => cache.trackPageRefusals(async refused => {
      const matches = await access.read(signal, () => searchLibrary(api, term, model?.id, kind, signal));
      return availableMatches(matches, refused);
    }),
    staleTime: refusal ? 0 : 60_000,
  });
  const fallback = !refusal && liveSearch && hasQuery && onlineResults.isError && retryableRead(onlineResults.error);
  const delayedTerm = useDebounced(term, 400);
  const checking = !refusal && liveSearch && hasQuery && term === delayedTerm && onlineResults.isPending;
  const savedResults = useInfiniteQuery({
    queryKey: ['library-offline', term, model?.id ?? null, kind, manual?.id ?? null],
    enabled: settled && !refusal && (!liveSearch || fallback || checking) && hasQuery,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => cache.searchOffline(term, model?.id, kind, {
      documentId: manual?.id, offset: pageParam,
    }),
    getNextPageParam: batch => batch.next,
    select: useCallback((data: InfiniteData<SavedMatches>) => savedMatches(data.pages, term), [term]),
  });

  // A saved match is useful while the request runs. A local miss cannot
  // rule out an online result, so keep searching until the server replies.
  const searchSaved = !refusal && (!liveSearch || fallback || (checking && !!savedResults.data?.length));
  const onlineMatches = settled && !refusal && !searchSaved && onlineResults.isSuccess && hasQuery ? onlineResults.data : undefined;
  const offlineMatches = settled && searchSaved && term ? savedResults.data : undefined;
  const resultCount = onlineMatches
    ? onlineMatches.fault_codes.length + onlineMatches.parts.length + onlineMatches.hits.length
    : offlineMatches?.length;
  const more = !!offlineMatches && savedResults.hasNextPage;
  const activeSearch = searchSaved ? savedResults : onlineResults;
  // A local miss, a model filter and a failed inventory read cannot establish
  // that the company has no documents.
  const inventory = useQuery({
    queryKey: ['company-manuals'],
    enabled: liveSearch && !fixedModel && (hasQuery ? !!onlineMatches && resultCount === 0 : references.data?.length === 0),
    queryFn: ({ signal }) => hasCompanyManuals(api, signal),
    retry: false,
  });
  const emptyCompany = liveSearch && !fixedModel && inventory.isSuccess && !inventory.isFetching && !inventory.data;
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
          <IconButton icon="arrow-left" label={libraryText.backLibrary} onPress={() => savedOnly ? router.setParams({ saved: '' }) : leaveSearch()} />
          <Text accessibilityRole="header" variant="bodyStrong" align="center" style={styles.flex}>{savedOnly ? commonText.savedPages : commonText.search}</Text>
          <View style={styles.trailing}>
            {online ? <IconButton icon="tune-variant" label={libraryText.filterModel} onPress={() => setPicking(true)} testID="model-filter" /> : null}
          </View>
        </View>
      ) : (
        <LargeHeader
          title={commonText.library}
          trailing={online ? (
            <View style={styles.filterCircle}>
              <IconButton icon="tune-variant" label={libraryText.filterModel} onPress={() => setPicking(true)} testID="model-filter" />
            </View>
          ) : (
            <View style={styles.offline}>
              <Tag tone="dark" label={commonText.offline} icon={compact ? undefined : 'cloud-off-outline'} />
            </View>
          )}
        />
      )}
      <SearchField input={input} label={commonText.search} testID="library-search" value={q} maxLength={300}
        placeholder={narrow ? (compact ? commonText.search : libraryText.searchManuals) : savedOnly ? libraryText.searchSaved : libraryText.prompt}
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
        <Banner tone="offline" icon="cloud-off-outline">{libraryText.savedOnly}</Banner>
      ) : null}

      {online && download?.isError && !q.trim() ? (
        <View>
          <Banner tone="info" title={libraryText.downloadFailed}>
            {first ? libraryText.outdated : libraryText.searchInstead}
          </Banner>
          {retryableRead(download.error) ? (
            <Button label={libraryText.retryDownload} variant="quiet" icon="refresh" loading={download.isFetching} onPress={() => void download.refetch()} />
          ) : null}
        </View>
      ) : null}
      {online && download && !download.isError && incomplete && !q.trim() ? (
        <View>
          <Banner tone="info" title={incomplete.title}>{incomplete.message}</Banner>
          <Button label={libraryText.retryDownload} variant="quiet" icon="refresh" loading={download.isFetching} onPress={() => void download.refetch()} />
        </View>
      ) : null}
      {q.trim() ? (
        <View style={brief ? styles.briefResults : styles.results}>
          {settled && fallback ? (
            <View>
              <Banner tone="info" title={libraryText.offlineSearch}>{libraryText.savedFallback}</Banner>
              <Button label={libraryText.retryOnline} variant="quiet" icon="refresh" loading={onlineResults.isFetching} onPress={() => void onlineResults.refetch()} />
            </View>
          ) : null}
          {refusal && onlineResults.isFetching && settled ? <Loading label={commonText.checkingAccess} /> :
            (activeSearch.isFetching && !savedResults.isFetchingNextPage) || !settled ? <ActivityIndicator color={color.action.primary} accessibilityLabel={libraryText.searching} /> : null}
          {failure && !(refusal && onlineResults.isFetching) && !(searchSaved && savedResults.isFetchNextPageError) ? (
            <Banner tone="danger" action={(refusal || unverifiedModel) && online ? (
              <Button label={libraryText.retryOnline} variant="quiet" onPress={() => void onlineResults.refetch()} />
            ) : undefined}>
              {unverifiedModel ? libraryText.verifyFailed : describeError(failure)}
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
                    title={libraryText.matches(resultCount, more, searchSaved)} />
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
          {resultCount === 0 && onlineMatches && emptyCompany ? (
            <EmptyState compact={narrow || typing} icon="book-search-outline" title={libraryText.emptyCompany}
              message={libraryText.addModel} />
          ) : resultCount === 0 ? (
            <EmptyState compact={narrow || typing} icon="magnify" title={searchSaved ? libraryText.noSaved : libraryText.noMatches}
              message={kind ? libraryText.emptyKind(term, pageTypeLabels[kind]) :
                libraryText.emptySearch(term, !!model && !fixedModel)}
              actionLabel={kind ? libraryText.allTypesCta : undefined} onAction={() => { setKind(null); showSearch(); }} />
          ) : null}
          {resultCount === 0 && onlineMatches && (emptyCompany || !kind) ? <ManualHelp /> : null}
          {onlineMatches?.fault_codes.map((code) => <FaultCodeRow compact={compact} brief={typing} key={code.id} code={code} />)}
          {onlineMatches?.parts.map(part => <PartRow compact={compact} key={part.id} part={part} />)}
          {onlineMatches?.hits.map((page) => (
            <ReferenceRow compact={compact} key={page.page_id} id={page.page_id} label={page.document_title} number={page.number} detail={snippet(page.snippet, term)} icon={referenceIcon(page.kind)} />
          ))}
        </View>
      ) : first && current ? (
        <View style={!narrow && styles.browse}>
          {showCover ? (
            <>
              {!sharedLabel ? (
                <View style={[styles.eyebrow, narrow && styles.tightEyebrow]}>
                  <Text variant="footnote" tone="secondary" style={[styles.mono, styles.modelLabel]}>{fixedModel ? libraryText.service : browseModel?.label.toUpperCase() ?? libraryText.manualsTitle}</Text>
                  <Icon name={textOnly ? 'text-box-outline' : 'check-all'} size={17} tint={textOnly ? color.text.secondary : color.verified.text} />
                  <Text variant="footnote" tone={textOnly ? 'secondary' : 'verified'}>{savedLabel}</Text>
                </View>
              ) : null}
              <PressableScale accessibilityRole="button" accessibilityLabel={libraryText.openTitle(first.document_title)}
                accessibilityHint={sharedLabel ? savedLabel : undefined} depth={0.985} onPress={() => openPage(first.id)}
                style={[styles.cover, compact && styles.tightCover]}>
                <View style={[styles.coverCopy, compact && styles.tightCopy]}>
                  <View style={styles.coverMeta}>
                    <Text variant="footnote" style={[styles.mono, styles.onDark]}>{libraryText.pageCount(manualPages.length).toUpperCase()}</Text>
                    {sharedLabel ? <Text variant="footnote" style={styles.onDark}>{savedLabel}</Text> : null}
                  </View>
                  <Text variant={compact ? 'headline' : 'title2'} tone="inverse">{first.document_title}</Text>
                  <View style={[styles.coverLink, compact && styles.tightLink]}>
                    <Text variant="subhead" tone="inverse" style={styles.openLabel}>{libraryText.open}</Text>
                    <Icon name="arrow-top-right" size={17} tint="#91F5D0" />
                  </View>
                </View>
              </PressableScale>
            </>
          ) : null}
          <ManualTools manuals={manuals} current={current} onChoose={setBook} />
          <Text variant="title3" accessibilityRole="header">{preview && visitModel ? libraryText.forVisit : commonText.availableOffline}</Text>
          {!showCover ? <Text variant="subhead" tone="secondary">{current.title}</Text> : null}
        </View>
      ) : references.isPending || (online && download?.isFetching) ? (
        <ActivityIndicator color={color.action.primary} accessibilityLabel={libraryText.loading} />
      ) : online && download?.isError ? null : references.error ? (
        <Banner tone="danger">{describeError(references.error)}</Banner>
      ) : !online ? (
        <Banner tone="offline" title={browseModel ? libraryText.noModelPages : libraryText.noSavedPages}>
          {libraryText.reconnect}
        </Banner>
      ) : (
        <>
          <EmptyState
            compact={narrow}
            icon="book-search-outline"
            title={savedOnly ? libraryText.noSavedPages : emptyCompany ? libraryText.emptyCompany : libraryText.searchTitle}
            message={savedOnly ? libraryText.howToStart : emptyCompany ? libraryText.addModel : libraryText.searchHint}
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
          if ('part' in item) return <PartRow compact={compact} part={item.part} />;
          if ('hit' in item) return (
            <>
              {item.heading && <Text variant="title3" style={styles.pagesHeading}>{commonText.savedPages}</Text>}
              <ReferenceRow compact={compact} id={item.id} label={item.hit.document_title} number={item.hit.number}
                detail={item.hit.snippet} icon="book-open-outline" />
            </>
          );
          const label = item.kind === 'other' ? item.document_title : pageTypeLabels[item.kind];
          const noScan = Platform.OS !== 'web' && !item.has_scan;
          const document = manuals.length > 1 && label !== item.document_title ? `, ${item.document_title}` : '';
          return (
            <ReferenceRow compact={compact} id={item.id} label={label} number={item.number} icon={referenceIcon(item.kind)}
              accessibilityLabel={libraryText.referenceLabel(label, item.number, document, noScan)}
              detail={noScan ? libraryText.textOnly : undefined} />
          );
        }}
        ListFooterComponent={q.trim() ? (
          <View style={styles.results}>
            {more && (
              <Button label={savedResults.isFetchNextPageError ? libraryText.retryMore : libraryText.moreSaved} variant="secondary"
                block disabled={savedResults.isFetching} loading={savedResults.isFetchingNextPage}
                onPress={() => void savedResults.fetchNextPage({ cancelRefetch: false })} />
            )}
            {online && !fixedModel ? <Button label={libraryText.changeModel} variant="secondary" block onPress={() => setPicking(true)} /> : null}
            <Button label={commonText.clearSearch} variant="quiet" block onPress={leaveSearch} />
          </View>
        ) : moreSaved ? (
          <Button label={libraryText.viewSaved} variant="quiet" block onPress={() => router.setParams({ saved: '1' })} />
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
    <Sheet visible={visible} onClose={onClose} focusOnShow={field} title={libraryText.filterModel}>
      <TextField ref={field} label={commonText.model} value={q} maxLength={equipmentSearchLimit} onChangeText={setQ} placeholder={libraryText.modelPrompt} autoCorrect={false} />
      {!online ? (
        <Text variant="callout" tone="secondary">{libraryText.modelOffline}</Text>
      ) : !text ? null : !settled || models.isFetching ? (
        <ActivityIndicator color={color.action.primary} accessibilityLabel={libraryText.finding} />
      ) : models.error ? (
        <Banner tone="danger" action={retryableRead(models.error)
          ? <Button label={commonText.tryAgain} variant="ghost" onPress={() => void models.refetch()} /> : undefined}>
          {describeError(models.error)}
        </Banner>
      ) : models.data?.items.length === 0 ? (
        <Text tone="secondary">{libraryText.noModels}</Text>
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
  openLabel: { flexShrink: 1 },
  coverLink: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 'auto', paddingTop: space.md },
  onDark: { color: '#C6D0E2' },
  thumbnail: { width: 43, height: 43, borderRadius: 13, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  modelRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56 },
});
