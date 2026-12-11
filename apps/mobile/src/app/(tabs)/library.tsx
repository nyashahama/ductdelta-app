import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, ScrollView, StyleSheet, TextInput, View, type TextInputInstance } from 'react-native';

import { describeError } from '@/api/errors';
import { searchLibrary, searchModels } from '@/api/endpoints';
import type { EquipmentModel, FaultCode } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { useJobDetails, useJobs } from '@/features/jobs/queries';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, Button, Chip, color, EmptyState, Icon, IconButton, type IconName, LargeHeader, PressableScale, Screen, Sheet, space, Text, TextField, type } from '@/ui';
import { Photo } from '@/ui/Photo';
import { useDebounced } from '@/ui/useDebounced';

type Model = { id: string; label: string };

function openPage(id: string) {
  Keyboard.dismiss();
  router.push({ pathname: '/page/[id]', params: { id } });
}

function ReferenceRow({ id, label, number, icon, detail, source, accessibilityLabel }: { id: string; label: string; number: number; icon: IconName; detail?: string; source?: string; accessibilityLabel?: string }) {
  return (
    <PressableScale
      depth={0.985}
      onPress={() => openPage(id)}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? `${label}, page ${number}`}
      style={styles.reference}
    >
      <View style={styles.thumbnail}>
        <Icon name={icon} size={21} tint={color.action.primary} />
      </View>
      <View style={styles.flex}>
        <Text variant="bodyStrong">{label}</Text>
        {source ? <Text variant="footnote" tone="secondary">{source}</Text> : null}
        {detail ? <Text variant="subhead" tone="secondary" numberOfLines={3}>{detail}</Text> : null}
      </View>
      <Text variant="footnote" tone="secondary" style={styles.mono}>{`p. ${number}`}</Text>
      <Icon name="arrow-top-right" size={17} tint={color.text.secondary} />
    </PressableScale>
  );
}

function FaultCodeRow({ code }: { code: FaultCode }) {
  return (
    <ReferenceRow
      id={code.page_id}
      label={`${code.code} · ${code.meaning}`}
      accessibilityLabel={`Fault code ${code.code}: ${code.meaning}`}
      number={code.page_number}
      source={code.document_title}
      detail={code.probable_causes.length ? `Likely: ${code.probable_causes.join(', ')}` : undefined}
      icon="alert-outline"
    />
  );
}

function referenceIcon(kind: string): IconName {
  if (kind === 'fault_table') return 'alert-outline';
  if (kind === 'spec') return 'gauge';
  if (kind === 'parts') return 'layers-outline';
  return 'book-open-outline';
}

const pageLabels: Record<string, string> = {
  fault_table: 'Fault codes',
  spec: 'Specifications',
  parts: 'Parts',
  procedure: 'Service procedure',
  wiring: 'Wiring',
};

export default function Library() {
  const { saved } = useLocalSearchParams<{ saved?: string }>();
  return <LibraryContent key={saved === '1' ? 'saved' : 'all'} savedOnly={saved === '1'} />;
}

function LibraryContent({ savedOnly }: { savedOnly: boolean }) {
  const api = useApi();
  const { cache } = useData();
  const online = useOnline();
  const client = useQueryClient();
  const input = useRef<TextInputInstance>(null);
  const [q, setQ] = useState('');
  const [model, setModel] = useState<Model | null>(null);
  const [picking, setPicking] = useState(false);
  const [searchingView, setSearchingView] = useState(false);
  const term = useDebounced(q.trim(), 300);
  const liveSearch = online && !savedOnly;

  useFocusEffect(useCallback(() => {
    void client.invalidateQueries({ queryKey: ['library-saved'] });
  }, [client]));

  const jobs = useJobs('me');
  const activeIds = (jobs.data?.items ?? []).filter((job) => job.status === 'in_progress').map((job) => job.id);
  const openIds = (jobs.data?.items ?? []).filter((job) => job.status === 'open').map((job) => job.id);
  const details = useJobDetails([...activeIds, ...openIds].slice(0, 25));
  const todaysModels = useMemo(() => {
    const seen = new Map<string, string>();
    for (const detail of details) {
      const asset = detail.data?.asset;
      if (asset?.equipment_model_id && !seen.has(asset.equipment_model_id)) {
        seen.set(asset.equipment_model_id, asset.equipment_model
          ? `${asset.equipment_model.manufacturer} ${asset.equipment_model.family}`
          : `${asset.manufacturer_text} ${asset.model_text}`);
      }
    }
    return [...seen].map(([id, label]) => ({ id, label }));
  }, [details]);

  const visitModel = todaysModels[0];
  const quickModels = !online || searchingView ? todaysModels : [];
  const browseModel = model ?? (savedOnly ? undefined : visitModel);
  const references = useQuery({
    queryKey: ['library-saved', browseModel?.id ?? null],
    queryFn: () => cache.listSavedPages(browseModel?.id),
  });
  const pages = references.data ?? [];
  const first = pages[0];
  const manualPages = first ? pages.filter((page) => page.document_id === first.document_id) : [];

  const onlineResults = useQuery({
    queryKey: ['library', term, model?.id ?? null],
    enabled: liveSearch && term.length >= 2,
    queryFn: ({ signal }) => searchLibrary(api, term, model?.id, signal),
    staleTime: 60_000,
  });
  const savedResults = useQuery({
    queryKey: ['library-offline', term, model?.id ?? null],
    enabled: !liveSearch && term.length >= 1,
    queryFn: () => cache.searchOffline(term, model?.id),
  });

  const settled = q.trim() === term;
  const onlineMatches = settled && liveSearch && term.length >= 2 ? onlineResults.data : undefined;
  const offlineMatches = settled && !liveSearch && term ? savedResults.data : undefined;
  const resultCount = onlineMatches
    ? onlineMatches.fault_codes.length + onlineMatches.parts.length + onlineMatches.hits.length
    : offlineMatches ? offlineMatches.faultCodes.length + offlineMatches.pages.length : undefined;
  const activeSearch = liveSearch ? onlineResults : savedResults;

  function leaveSearch() {
    input.current?.blur();
    setSearchingView(false);
    setQ('');
    if (savedOnly) router.setParams({ saved: '' });
  }

  return (
    <Screen contentStyle={styles.content}>
      {searchingView || savedOnly ? (
        <View style={styles.searchHeader}>
          <IconButton icon="arrow-left" label="Back to library" onPress={leaveSearch} />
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
          ) : undefined}
        />
      )}
      <View style={styles.search}>
        <Icon name="magnify" size={22} tint={color.text.secondary} />
        <TextInput
          ref={input}
          style={styles.searchInput}
          accessibilityLabel="Search"
          value={q}
          onChangeText={(value) => {
            setQ(value);
            setSearchingView(true);
          }}
          onFocus={() => setSearchingView(true)}
          placeholder={savedOnly ? 'Search saved pages and fault codes' : 'Search codes, parts or a symptom'}
          placeholderTextColor={color.text.secondary}
          returnKeyType="search"
          autoCorrect={false}
          testID="library-search"
        />
        {q ? <IconButton icon="close" label="Clear search" onPress={() => { setQ(''); input.current?.focus(); }} /> : null}
      </View>
      {model || quickModels.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters} keyboardShouldPersistTaps="handled">
          {model ? <Chip label={model.label} icon="close" selected onPress={() => setModel(null)} /> : null}
          {quickModels.filter((item) => item.id !== model?.id).map((item) => (
            <Chip key={item.id} label={item.label} onPress={() => setModel(item)} />
          ))}
        </ScrollView>
      ) : null}
      {!online ? (
        <Banner tone="offline" title="Offline">Searching the pages and fault codes saved on this phone.</Banner>
      ) : null}

      {q.trim() ? (
        <View style={styles.results}>
          {activeSearch.isFetching || q.trim() !== term ? <ActivityIndicator color={color.action.primary} /> : null}
          {!activeSearch.isFetching && liveSearch && term.length === 1 ? <Text variant="footnote" tone="secondary">Enter at least two characters to search.</Text> : null}
          {activeSearch.error ? <Banner tone="danger">{describeError(activeSearch.error)}</Banner> : null}
          {resultCount === 0 ? (
            <EmptyState icon="magnify" title="No matching pages" message={`No results for “${term}”. ${model ? 'Check your search or clear the model filter.' : 'Check the code or try different words.'}`} />
          ) : resultCount ? (
            <Text variant="title1" accessibilityRole="header">{`${resultCount} ${resultCount === 1 ? 'match' : 'matches'}`}</Text>
          ) : null}
          {offlineMatches?.faultCodes.length ? <Text variant="kicker" tone="secondary">Fault codes</Text> : null}
          {(onlineMatches?.fault_codes ?? offlineMatches?.faultCodes ?? []).map((code) => <FaultCodeRow key={code.id} code={code} />)}
          {onlineMatches?.parts.map((part) => (
            <ReferenceRow key={part.id} id={part.page_id} label={part.part_number} number={part.page_number} source={part.document_title} detail={part.description} icon="layers-outline" />
          ))}
          {onlineMatches?.hits.map((page) => (
            <ReferenceRow key={page.page_id} id={page.page_id} label={page.document_title} number={page.number} detail={page.snippet} icon={referenceIcon(page.kind)} />
          ))}
          {offlineMatches?.pages.length ? <Text variant="title3">Saved pages</Text> : null}
          {offlineMatches?.pages.map((page) => (
            <ReferenceRow key={page.id} id={page.id} label={page.document_title} number={page.number} detail={page.snippet} icon="book-open-outline" />
          ))}
          {online ? <Button label="Change model" variant="secondary" block onPress={() => setPicking(true)} /> : null}
          <Button label="Clear search" variant="quiet" block onPress={leaveSearch} />
        </View>
      ) : first ? (
        <View style={styles.browse}>
          {!savedOnly && !searchingView ? (
            <>
              <View style={styles.eyebrow}>
                <Text variant="footnote" tone="secondary" style={[styles.mono, styles.modelLabel]}>{browseModel?.label.toUpperCase() ?? 'MANUALS'}</Text>
                <Icon name="check-all" size={17} tint={color.verified.text} />
                <Text variant="footnote" tone="verified">Saved</Text>
              </View>
              <PressableScale accessibilityRole="button" accessibilityLabel={`Open ${first.document_title}`} depth={0.985} onPress={() => openPage(first.id)} style={styles.cover}>
                <View style={styles.coverCopy}>
                  <Text variant="footnote" style={[styles.mono, styles.onDark]}>{`${manualPages.length} SAVED ${manualPages.length === 1 ? 'PAGE' : 'PAGES'}`}</Text>
                  <Text variant="title2" tone="inverse" numberOfLines={2} adjustsFontSizeToFit>{first.document_title}</Text>
                  <View style={styles.coverLink}>
                    <Text variant="subhead" tone="inverse">Open manual</Text>
                    <Icon name="arrow-top-right" size={17} tint="#91F5D0" />
                  </View>
                </View>
                <Photo kind="unit" style={styles.coverPhoto} />
              </PressableScale>
            </>
          ) : null}
          <Text variant="title3" accessibilityRole="header">{!savedOnly && !searchingView && !model && visitModel ? 'For this visit' : 'Available offline'}</Text>
          {(savedOnly || searchingView || model ? pages : pages.slice(0, 3)).map((page) => (
            <ReferenceRow key={page.id} id={page.id} label={pageLabels[page.kind] ?? page.document_title} number={page.number} source={page.document_id === first.document_id && !savedOnly ? undefined : page.document_title} icon={referenceIcon(page.kind)} />
          ))}
          {!savedOnly && !searchingView && !model && pages.length > 3 ? (
            <Button label="View saved pages" variant="quiet" block onPress={() => router.setParams({ saved: '1' })} />
          ) : null}
        </View>
      ) : references.isPending ? (
        <ActivityIndicator color={color.action.primary} />
      ) : references.error ? (
        <Banner tone="danger">{describeError(references.error)}</Banner>
      ) : (
        <EmptyState
          icon="book-search-outline"
          title={savedOnly ? 'No saved pages' : 'Search your manuals'}
          message={savedOnly ? 'Pages from the units on your jobs appear here when saved to this phone.' : 'Try a fault code, a part number or a symptom.'}
        />
      )}
      <ModelSheet visible={picking} onClose={() => setPicking(false)} onPick={(item) => setModel({ id: item.id, label: `${item.manufacturer} ${item.family}` })} />
    </Screen>
  );
}

function ModelSheet({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (model: EquipmentModel) => void }) {
  const api = useApi();
  const online = useOnline();
  const [q, setQ] = useState('');
  const term = useDebounced(q.trim(), 250);
  const models = useQuery({ queryKey: ['models', term], enabled: visible && online && term.length >= 1, queryFn: () => searchModels(api, term), staleTime: 5 * 60_000 });
  return (
    <Sheet visible={visible} onClose={onClose} title="Filter by model">
      <TextField label="Model" value={q} onChangeText={setQ} placeholder="Search by manufacturer or model" autoCorrect={false} autoFocus />
      {!online ? (
        <Text variant="callout" tone="secondary">Model search needs a connection.</Text>
      ) : models.isFetching ? (
        <ActivityIndicator color={color.action.primary} />
      ) : models.error ? (
        <Banner tone="danger">{describeError(models.error)}</Banner>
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
  content: { paddingHorizontal: space.xxl, gap: space.md },
  flex: { flex: 1 },
  filterCircle: { borderRadius: 24, backgroundColor: color.bg.surface, alignSelf: 'center' },
  searchHeader: { flexDirection: 'row', alignItems: 'center', marginHorizontal: -space.md },
  trailing: { width: 48 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 15, backgroundColor: color.bg.surface, borderRadius: 16 },
  searchInput: { ...type.body, flex: 1, minHeight: 56, paddingVertical: space.sm, color: color.text.primary },
  filters: { gap: space.sm },
  results: { gap: space.md, paddingVertical: space.md },
  browse: { paddingTop: space.md },
  eyebrow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: space.md, minHeight: 26 },
  modelLabel: { flex: 1 },
  mono: { fontFamily: 'GeistMono-500', fontWeight: 'normal', letterSpacing: 0.45 },
  cover: { flexDirection: 'row', minHeight: 143, backgroundColor: color.offline.bg, borderRadius: 19, overflow: 'hidden', marginBottom: 18 },
  coverCopy: { flex: 11, padding: 17, gap: 5 },
  coverPhoto: { flex: 10 },
  coverLink: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 'auto', paddingTop: space.md },
  onDark: { color: '#C6D0E2' },
  reference: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 66, paddingVertical: space.sm, borderBottomColor: color.border.subtle, borderBottomWidth: StyleSheet.hairlineWidth },
  thumbnail: { width: 43, height: 43, borderRadius: 13, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  modelRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56 },
});
