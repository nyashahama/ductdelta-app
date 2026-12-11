import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { describeError, NetworkError } from '@/api/errors';
import { getPage } from '@/api/endpoints';
import { useApi } from '@/auth/session';
import { ZoomableImage } from '@/features/library/ZoomableImage';
import { useOnline } from '@/offline/network';
import { useData } from '@/offline/DataProvider';
import { Banner, color, EmptyState, Loading, SegmentedControl, space, Text } from '@/ui';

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

  if (page.isPending) {
    return <Loading label="Loading page" />;
  }
  if (!page.data) {
    return <EmptyState icon="book-alert-outline" title="Page not available" message={page.error instanceof NetworkError ? 'Connect to open this page. It is not saved on this phone.' : page.error ? describeError(page.error) : undefined} actionLabel="Try again" onAction={() => void page.refetch()} />;
  }
  const data = page.data;
  const offline = 'offline' in data;
  const image = data.image_url;
  const shown = tab ?? (image ? 'page' : 'text');

  return (
    <>
      <Stack.Screen options={{ title: `${data.document_title} · p.${data.number}` }} />
      <View style={[styles.root, { paddingBottom: insets.bottom + space.md }]}>
        {data.warnings.length > 0 ? (
          <Banner tone="safety" title="Warnings on this page">
            {data.warnings.join('\n')}
          </Banner>
        ) : null}
        {offline ? (
          <Banner tone="info" icon="cloud-off-outline">
            {image ? 'Saved copy. You are offline.' : 'Showing page text offline.'}
          </Banner>
        ) : null}
        {image ? (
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
          <ZoomableImage source={offline ? { uri: image } : { uri: image, cacheKey: `page-${data.id}` }} label={`${data.document_title}, page ${data.number}`} />
        ) : (
          <ScrollView style={styles.textBox} contentContainerStyle={styles.textContent}>
            <Text variant="body" selectable style={styles.text}>
              {data.text || 'This page has no text.'}
            </Text>
          </ScrollView>
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas, paddingHorizontal: space.lg, paddingTop: space.md, gap: space.md },
  textBox: { flex: 1, backgroundColor: color.bg.surface, borderRadius: 16 },
  textContent: { padding: space.lg },
  text: { lineHeight: 28 },
});
