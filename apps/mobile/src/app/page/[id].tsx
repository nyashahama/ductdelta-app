import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { describeError, NetworkError } from '@/api/errors';
import { getPage } from '@/api/endpoints';
import { useApi } from '@/auth/session';
import { ZoomableImage } from '@/features/library/ZoomableImage';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, EmptyState, IconButton, Loading, SegmentedControl, shadow, space, Text } from '@/ui';
import { TopBar } from '@/ui/TopBar';

type ViewedPage = Awaited<ReturnType<typeof getPage>> | (Omit<Awaited<ReturnType<typeof getPage>>, 'image_url'> & { image_url: string | null; offline: true });

/** A cited manual page: zoomable scan, its text, and its warnings first. */
export default function PageScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { cache } = useData();
  const online = useOnline();
  const client = useQueryClient();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<'page' | 'text' | null>(null);
  const [expanded, setExpanded] = useState(false);
  const cachedPage = useQuery({
    queryKey: ['page-is-saved', id],
    queryFn: async () => !!await cache.page(id),
    enabled: online,
  });
  const page = useQuery({
    queryKey: ['page', id, online],
    queryFn: async (): Promise<ViewedPage> => {
      if (online) {
        try {
          return await getPage(api, id);
        } catch (error) {
          if (!(error instanceof NetworkError)) throw error;
        }
      }
      const saved = await cache.page(id);
      if (saved) return { ...saved, offline: true };
      // A previously opened page may still be in memory even if the job's
      // prefetch did not include it. Only its text can be trusted offline.
      const opened = client.getQueryData<ViewedPage>(['page', id, true]);
      if (opened) return { ...opened, image_url: null, offline: true };
      throw new NetworkError('Page unavailable offline');
    },
    staleTime: 5 * 60_000,
  });

  const data = page.data;
  const offline = !!data && 'offline' in data;
  const image = data?.image_url;
  const shown = tab ?? (image ? 'page' : 'text');

  function goBack() {
    if (expanded) {
      setExpanded(false);
    } else if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/library');
    }
  }

  return (
    <View style={styles.root}>
      <TopBar
        title={expanded ? 'Page detail' : data?.document_title ?? 'Manual'}
        onBack={goBack}
        trailing={data ? (
          <IconButton
            icon={expanded ? 'magnify-minus-outline' : 'magnify-plus-outline'}
            label={expanded ? 'Return to page' : 'Open page detail'}
            onPress={() => setExpanded(!expanded)}
            testID={expanded ? undefined : 'zoom-in'}
          />
        ) : undefined}
      />
      <View style={[styles.content, { paddingBottom: Math.max(insets.bottom, space.xl) }]}>
        {page.isPending ? <Loading label="Loading page" /> : null}
        {!page.isPending && !data ? (
          <EmptyState
            icon="cloud-off-outline"
            title="Page unavailable"
            message={page.error instanceof NetworkError ? 'This page is not saved on this phone. Reconnect or open a saved copy.' : page.error ? describeError(page.error) : undefined}
            actionLabel="Try again"
            onAction={() => void page.refetch()}
          />
        ) : null}
        {data ? (
          <>
            <View style={styles.metadata}>
              <Text variant="footnote" tone="secondary" style={styles.mono}>{`PAGE ${data.number}`}</Text>
              {offline || cachedPage.data ? <Text variant="subhead" tone="verified">Saved to phone</Text> : null}
            </View>
            {offline ? (
              <Banner tone="offline" icon="cloud-off-outline" title={!image ? 'Showing page text offline.' : undefined}>
                {image ? 'Available offline.' : 'Only the text is saved on this phone. Connect to view the scan.'}
              </Banner>
            ) : null}
            {data.warnings.length > 0 ? (
              <Banner tone="safety" title="Warnings on this page">
                {data.warnings.join('\n')}
              </Banner>
            ) : null}
            {image && !expanded ? (
              <SegmentedControl
                value={shown}
                onChange={setTab}
                options={[
                  { value: 'page', label: 'Page' },
                  { value: 'text', label: 'Text' },
                ]}
                testID="page-tab"
              />
            ) : null}
            {shown === 'page' && image ? (
              <ZoomableImage source={offline ? { uri: image } : { uri: image, cacheKey: `page-${data.id}` }} label={`${data.document_title}, page ${data.number}`} expanded={expanded} />
            ) : (
              <ScrollView style={styles.textBox} contentContainerStyle={styles.textContent}>
                <Text variant="footnote" tone="action" style={styles.mono}>{data.document_title.toUpperCase()}</Text>
                <View style={styles.paperRule} />
                <Text variant={expanded ? 'title2' : 'callout'} selectable>
                  {data.text || 'This page has no text.'}
                </Text>
                <View style={styles.paperFoot}>
                  <Text variant="footnote" tone="secondary" style={styles.mono}>{`PAGE ${data.number}`}</Text>
                </View>
              </ScrollView>
            )}
            <Button label={expanded ? 'Return to page' : 'Done reading'} size="large" block onPress={goBack} style={styles.action} />
          </>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.sunken },
  content: { flex: 1, width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: space.xxl, paddingTop: space.md, gap: space.md },
  metadata: { minHeight: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  mono: { fontFamily: 'GeistMono-500', fontWeight: 'normal', letterSpacing: 0.55 },
  textBox: { flex: 1, backgroundColor: color.bg.canvas, borderRadius: 8, ...shadow.raised },
  textContent: { flexGrow: 1, padding: 22, gap: 13 },
  paperRule: { height: 2, backgroundColor: color.text.primary },
  paperFoot: { marginTop: 'auto', paddingTop: space.md, borderTopColor: color.border.subtle, borderTopWidth: StyleSheet.hairlineWidth },
  action: { marginTop: space.lg },
});
