import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { BackHandler, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError, ContractError, describeError, NetworkError, recordUnavailable, retryableRead } from '@/api/errors';
import { getPage } from '@/api/endpoints';
import { useApi } from '@/auth/session';
import { ZoomableImage } from '@/features/library/ZoomableImage';
import { useData } from '@/offline/DataProvider';
import { deletePageImages } from '@/offline/pageImages';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, EmptyState, IconButton, Loading, SegmentedControl, shadow, space, Text } from '@/ui';
import { TopBar } from '@/ui/TopBar';

type ViewedPage = Awaited<ReturnType<typeof getPage>> | (Omit<Awaited<ReturnType<typeof getPage>>, 'image_url'> & { image_url: string | null; offline: true; saved: boolean });

/** A cited manual page: zoomable scan, its text, and its warnings first. */
export default function PageScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Reader key={id} id={id} />;
}

function Reader({ id }: { id: string }) {
  const api = useApi();
  const { cache } = useData();
  const online = useOnline();
  const client = useQueryClient();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<'page' | 'text' | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const cachedPage = useQuery({
    queryKey: ['page-is-saved', id],
    queryFn: () => cache.savedPagePosition(id),
    staleTime: 0,
  });
  const page = useQuery({
    queryKey: ['page', id, online],
    queryFn: async ({ signal }): Promise<ViewedPage> => {
      let failure: unknown;
      if (online) {
        try {
          const fresh = await getPage(api, id, signal);
          if (fresh.id !== id) throw new ContractError('page', 'Received a different page');
          return fresh;
        } catch (error) {
          if (signal.aborted) throw error;
          if (recordUnavailable(error)) {
            deletePageImages(await cache.forgetPage(id));
            // Remove earlier copies from both sides of a connection change.
            client.setQueriesData({ queryKey: ['page', id] }, null);
            for (const key of ['library-saved', 'library-offline', 'page-is-saved']) {
              void client.invalidateQueries({ queryKey: [key] });
            }
          }
          if (!(error instanceof NetworkError || (error instanceof ApiError && retryableRead(error)))) throw error;
          failure = error;
        }
      }
      const saved = await cache.page(id);
      if (saved) return { ...saved, offline: true, saved: true };
      // A previously opened page may still be in memory even if the job's
      // prefetch did not include it. Only its text can be trusted offline.
      const opened = client.getQueryData<ViewedPage>(['page', id, true]);
      if (opened) return { ...opened, image_url: null, offline: true, saved: false };
      throw failure ?? new NetworkError('Page unavailable offline');
    },
    // A diagram can finish downloading while its text is already in memory.
    staleTime: query => query.state.data && 'offline' in query.state.data ? 0 : 5 * 60_000,
  });

  const data = recordUnavailable(page.error) ? undefined : page.data;
  const offline = !!data && 'offline' in data;
  const position = data && cachedPage.data?.document_id === data.document_id && cachedPage.data.number === data.number
    ? cachedPage.data : null;
  const previous = position?.previous;
  const next = position?.next;
  const saved = offline ? data.saved : !!position;
  const scanFailed = !!failedImage && data?.image_url === failedImage;
  const image = scanFailed ? null : data?.image_url;
  const scanSaved = offline ? !!image : !!position?.has_scan;
  const shown = image ? tab ?? 'page' : 'text';

  useFocusEffect(useCallback(() => {
    if (!expanded) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      setExpanded(false);
      return true;
    });
    return () => back.remove();
  }, [expanded]));

  async function retryScan() {
    const result = await page.refetch();
    if (result.isSuccess && result.data && !('offline' in result.data)) {
      setFailedImage(null);
      setTab('page');
    }
  }

  function turnPage(pageId: string) {
    // Replacing the page leaves Back pointing to the step, draft or search that opened it.
    router.replace({ pathname: '/page/[id]', params: { id: pageId } });
  }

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
          <ScrollView contentContainerStyle={styles.reading} tabIndex={Platform.OS === 'web' ? 0 : undefined}
            accessibilityLabel={Platform.OS === 'web' ? 'Manual page' : undefined}>
            <View style={styles.metadata}>
              <Text variant="footnote" tone="secondary" style={styles.mono}>{`PAGE ${data.number}`}</Text>
              {saved ? (
                <Text variant="subhead" tone={scanSaved ? 'verified' : 'secondary'}>
                  {scanSaved ? (offline ? 'Saved offline' : 'Saved to phone') : 'Text saved'}
                </Text>
              ) : null}
            </View>
            {offline && !image ? (
              <Banner tone="offline" icon="cloud-off-outline" title="Showing page text offline.">
                {saved ? 'Connect to view the scan.' : 'This copy is temporary. Reconnect before leaving the app to see the scan.'}
              </Banner>
            ) : scanFailed ? (
              <Banner tone="info" title="Scan unavailable">You can still read the page text.</Banner>
            ) : null}
            {online && (scanFailed || offline) ? (
              <Button label="Retry scan" variant="quiet" icon="refresh" loading={page.isFetching} onPress={() => void retryScan()} />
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
              <View style={styles.scan}>
                <ZoomableImage source={offline ? { uri: image } : { uri: image, cacheKey: `page-${data.id}` }}
                  label={`${data.document_title}, page ${data.number}`} expanded={expanded} onError={() => setFailedImage(image)} />
              </View>
            ) : (
              <View style={styles.textBox}>
                <Text variant="footnote" tone="action" style={styles.mono}>{data.document_title.toUpperCase()}</Text>
                <View style={styles.paperRule} />
                <Text variant={expanded ? 'title2' : 'callout'} selectable>
                  {data.text || 'This page has no text.'}
                </Text>
                <View style={styles.paperFoot}>
                  <Text variant="footnote" tone="secondary" style={styles.mono}>{`PAGE ${data.number}`}</Text>
                </View>
              </View>
            )}
          </ScrollView>
        ) : null}
        {data ? (
          <View style={styles.actions}>
            {!expanded && previous ? (
              <IconButton icon="chevron-left" tone="tinted" label={`Previous page, page ${data.number - 1}`}
                onPress={() => turnPage(previous)} />
            ) : null}
            <Button label={expanded ? 'Return to page' : 'Done reading'} size="large" style={styles.done} onPress={goBack} />
            {!expanded && next ? (
              <IconButton icon="chevron-right" tone="tinted" label={`Next page, page ${data.number + 1}`}
                onPress={() => turnPage(next)} />
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.sunken },
  content: { flex: 1, width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: space.xxl, paddingTop: space.md, gap: space.md },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  done: { flex: 1, paddingHorizontal: space.sm },
  metadata: { minHeight: 34, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  mono: { fontFamily: 'GeistMono-500', fontWeight: 'normal', letterSpacing: 0.55 },
  reading: { flexGrow: 1, gap: space.md, paddingBottom: space.md },
  scan: { flexGrow: 1, minHeight: 210 },
  textBox: { flexGrow: 1, padding: 22, gap: 13, backgroundColor: color.bg.canvas, borderRadius: 8, ...shadow.raised },
  paperRule: { height: 2, backgroundColor: color.text.primary },
  paperFoot: { marginTop: 'auto', paddingTop: space.md, borderTopColor: color.border.subtle, borderTopWidth: StyleSheet.hairlineWidth },
});
