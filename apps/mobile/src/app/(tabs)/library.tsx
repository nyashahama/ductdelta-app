import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { describeError } from '@/api/errors';
import { searchLibrary, searchModels } from '@/api/endpoints';
import type { EquipmentModel, FaultCode } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { useJobDetails, useJobs } from '@/features/jobs/queries';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, Chip, color, EmptyState, Icon, LargeHeader, PressableScale, radius, SectionHeader, Sheet, space, Text, TextField } from '@/ui';
import { useDebounced } from '@/ui/useDebounced';

type ModelFilter = { id: string; label: string } | null;

function openPage(id: string) {
  router.push({ pathname: '/page/[id]', params: { id } });
}

function FaultCodeRow({ code }: { code: FaultCode }) {
  return (
    <PressableScale depth={0.98} onPress={() => openPage(code.page_id)} accessibilityRole="button" accessibilityLabel={`Fault code ${code.code}: ${code.meaning}`} style={styles.result}>
      <View style={styles.codeBadge}>
        <Text variant="headline" tone="inverse" style={styles.tabular} chrome>
          {code.code}
        </Text>
      </View>
      <View style={styles.flex}>
        <Text variant="bodyStrong">{code.meaning}</Text>
        {code.probable_causes.length > 0 ? (
          <Text variant="footnote" tone="secondary" numberOfLines={2}>
            {`Likely: ${code.probable_causes.join(', ')}`}
          </Text>
        ) : null}
        <Text variant="footnote" tone="muted">{`${code.document_title} · p.${code.page_number}`}</Text>
      </View>
      <Icon name="chevron-right" size={22} tint={color.text.muted} />
    </PressableScale>
  );
}

function PageRow({ id, title, number, snippet, kind }: { id: string; title: string; number: number; snippet: string; kind?: string }) {
  return (
    <PressableScale depth={0.98} onPress={() => openPage(id)} accessibilityRole="button" accessibilityLabel={`${title}, page ${number}`} style={styles.result}>
      <View style={styles.pageNumber}>
        <Text variant="footnote" tone="secondary">Page</Text>
        <Text variant="title2" style={styles.tabular}>{number}</Text>
      </View>
      <View style={styles.flex}>
        <Text variant="bodyStrong">{title}</Text>
        <Text variant="callout" tone="secondary" numberOfLines={3}>{snippet}</Text>
        {kind && kind !== 'other' ? <Text variant="footnote" tone="muted">{kind.replaceAll('_', ' ')}</Text> : null}
      </View>
    </PressableScale>
  );
}

export default function Library() {
  const api = useApi();
  const { cache } = useData();
  const online = useOnline();
  const insets = useSafeAreaInsets();
  const [q, setQ] = useState('');
  const [model, setModel] = useState<ModelFilter>(null);
  const [picking, setPicking] = useState(false);
  const term = useDebounced(q.trim(), 300);

  const jobs = useJobs('me');
  const openIds = (jobs.data?.items ?? []).filter((j) => j.status === 'open' || j.status === 'in_progress').map((j) => j.id).slice(0, 25);
  const details = useJobDetails(openIds);
  const todaysModels = useMemo(() => {
    const seen = new Map<string, string>();
    for (const d of details) {
      const asset = d.data?.asset;
      if (asset?.equipment_model_id && !seen.has(asset.equipment_model_id)) {
        seen.set(asset.equipment_model_id, asset.equipment_model ? `${asset.equipment_model.manufacturer} ${asset.equipment_model.family}` : `${asset.manufacturer_text} ${asset.model_text}`);
      }
    }
    return [...seen].map(([id, label]) => ({ id, label }));
  }, [details]);

  const online_results = useQuery({
    queryKey: ['library', term, model?.id ?? null],
    enabled: online && term.length >= 2,
    queryFn: ({ signal }) => searchLibrary(api, term, model?.id, signal),
    staleTime: 60_000,
  });
  const offline_results = useQuery({
    queryKey: ['library-offline', term, model?.id ?? null],
    enabled: !online && term.length >= 1,
    queryFn: () => cache.searchOffline(term, model?.id),
  });
  const saved = useQuery({ queryKey: ['library-saved'], queryFn: () => cache.pageCount(), staleTime: 30_000 });

  const results = online ? online_results : null;
  const searching = online ? online_results.isFetching : offline_results.isFetching;
  const nothing =
    term &&
    ((online && online_results.data && online_results.data.fault_codes.length + online_results.data.parts.length + online_results.data.hits.length === 0) ||
      (!online && offline_results.data && offline_results.data.faultCodes.length + offline_results.data.pages.length === 0));

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={[styles.content, { paddingTop: insets.top + space.lg, paddingBottom: insets.bottom + space.huge }]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <LargeHeader title="Library" subtitle="Manuals, fault codes and parts" />
        <TextField
          label="Search"
          value={q}
          onChangeText={setQ}
          placeholder="Fault code, part or symptom"
          returnKeyType="search"
          autoCorrect={false}
          clearButtonMode="while-editing"
          testID="library-search"
        />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters} keyboardShouldPersistTaps="handled">
          {online ? <Chip label={model ? model.label : 'All models'} icon="filter-variant" selected={!!model} onPress={() => setPicking(true)} testID="model-filter" /> : null}
          {!online && model ? <Text variant="subhead" style={styles.selectedModel}>{model.label}</Text> : null}
          {model ? <Chip label="Clear" icon="close" onPress={() => setModel(null)} /> : null}
          {todaysModels
            .filter((m) => m.id !== model?.id)
            .map((m) => (
              <Chip key={m.id} label={m.label} icon="briefcase-outline" onPress={() => setModel(m)} />
            ))}
        </ScrollView>

        {!online ? (
          <Banner tone="offline" title="Offline">
            {`Searching ${model ? 'this model’s saved pages and fault codes' : 'the pages and fault codes saved on this phone'}.`}
          </Banner>
        ) : null}

        {!searching && online && term.length === 1 ? <Text variant="footnote" tone="secondary">Enter at least two characters to search.</Text> : null}
        {searching ? (
          <View style={styles.center}>
            <ActivityIndicator color={color.action.primary} />
          </View>
        ) : null}
        {online && online_results.error ? <Banner tone="danger">{describeError(online_results.error)}</Banner> : null}

        {!term ? (
          <EmptyState
            icon="book-search-outline"
            title="Search your manuals"
            message={saved.data ? `${saved.data} pages are saved for offline use, from the units on your jobs.` : 'Try a fault code like E4, a part number, or a symptom.'}
          />
        ) : null}
        {nothing ? <EmptyState icon="text-search" title={`Nothing for “${term}”`} message={model ? 'Try all models, or different words.' : 'Try different words, or a fault code.'} /> : null}

        {results?.data ? (
          <Animated.View entering={FadeIn.duration(180)} style={styles.sections}>
            {results.data.fault_codes.length > 0 ? (
              <>
                <SectionHeader title="Fault codes" />
                {results.data.fault_codes.map((c) => (
                  <FaultCodeRow key={c.id} code={c} />
                ))}
              </>
            ) : null}
            {results.data.parts.length > 0 ? (
              <>
                <SectionHeader title="Parts" />
                {results.data.parts.map((p) => (
                  <PressableScale key={p.id} depth={0.98} onPress={() => openPage(p.page_id)} accessibilityRole="button" style={styles.result}>
                    <View style={styles.pageIcon}>
                      <Icon name="package-variant-closed" size={22} tint={color.action.primary} />
                    </View>
                    <View style={styles.flex}>
                      <Text variant="bodyStrong" style={styles.tabular}>
                        {p.part_number}
                      </Text>
                      <Text variant="callout" tone="secondary">
                        {p.description}
                      </Text>
                      <Text variant="footnote" tone="muted">{`${p.document_title} · p.${p.page_number}`}</Text>
                    </View>
                  </PressableScale>
                ))}
              </>
            ) : null}
            {results.data.hits.length > 0 ? (
              <>
                <SectionHeader title="Pages" />
                {results.data.hits.map((h) => (
                  <PageRow key={h.page_id} id={h.page_id} title={h.document_title} number={h.number} snippet={h.snippet} kind={h.kind} />
                ))}
              </>
            ) : null}
          </Animated.View>
        ) : null}

        {!online && offline_results.data ? (
          <View style={styles.sections}>
            {offline_results.data.faultCodes.length > 0 ? (
              <>
                <SectionHeader title="Fault codes" />
                {offline_results.data.faultCodes.map((c) => (
                  <FaultCodeRow key={c.id} code={c} />
                ))}
              </>
            ) : null}
            {offline_results.data.pages.length > 0 ? (
              <>
                <SectionHeader title="Saved pages" />
                {offline_results.data.pages.map((p) => (
                  <PageRow key={p.id} id={p.id} title={p.document_title} number={p.number} snippet={p.snippet} />
                ))}
              </>
            ) : null}
          </View>
        ) : null}
      </ScrollView>
      <ModelSheet visible={picking} onClose={() => setPicking(false)} onPick={(m) => setModel({ id: m.id, label: `${m.manufacturer} ${m.family}` })} />
    </View>
  );
}

function ModelSheet({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (model: EquipmentModel) => void }) {
  const api = useApi();
  const online = useOnline();
  const [q, setQ] = useState('');
  const term = useDebounced(q.trim(), 250);
  const models = useQuery({ queryKey: ['models', term], enabled: visible && online && term.length >= 1, queryFn: () => searchModels(api, term), staleTime: 5 * 60_000 });
  return (
    <Sheet visible={visible} onClose={onClose} title="Filter by model" subtitle="Search the equipment models in your library.">
      <TextField label="Model" value={q} onChangeText={setQ} placeholder="e.g. 48TC or Carrier" autoCorrect={false} autoFocus />
      {!online ? (
        <Text variant="callout" tone="secondary">
          Model search needs a connection.
        </Text>
      ) : models.isFetching ? (
        <ActivityIndicator color={color.action.primary} />
      ) : (
        (models.data?.items ?? []).map((m) => (
          <PressableScale
            key={m.id}
            depth={0.98}
            onPress={() => {
              onPick(m);
              onClose();
            }}
            accessibilityRole="button"
            style={styles.modelRow}
          >
            <Icon name="hvac" size={22} tint={color.action.primary} />
            <View style={styles.flex}>
              <Text variant="bodyStrong">{`${m.manufacturer} ${m.family}`}</Text>
              <Text variant="footnote" tone="secondary">
                {m.kind.replace('_', ' ')}
              </Text>
            </View>
          </PressableScale>
        ))
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas },
  content: { paddingHorizontal: space.xl, gap: space.md, width: '100%', maxWidth: 720, alignSelf: 'center' },
  filters: { gap: space.sm },
  center: { paddingVertical: space.lg, alignItems: 'center' },
  sections: { gap: space.xs },
  result: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingVertical: space.lg, minHeight: 56, borderBottomWidth: 1, borderBottomColor: color.border.subtle },
  codeBadge: { minWidth: 56, height: 44, paddingHorizontal: space.sm, borderRadius: 10, backgroundColor: color.offline.bg, alignItems: 'center', justifyContent: 'center' },
  tabular: { fontVariant: ['tabular-nums'] },
  flex: { flex: 1, gap: 2 },
  pageIcon: { width: 40, height: 40, borderRadius: 10, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  selectedModel: { alignSelf: 'center' },
  pageNumber: { width: 56, alignItems: 'center', backgroundColor: color.info.bg, borderRadius: radius.sm, paddingVertical: space.xs },
  modelRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingHorizontal: space.sm, borderRadius: radius.button, backgroundColor: color.bg.surface },
});
