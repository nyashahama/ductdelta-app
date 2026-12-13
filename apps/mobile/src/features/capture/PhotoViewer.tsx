import type { ImageSource } from 'expo-image';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, Platform, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { defaultTimeoutMs, type ApiClient } from '@/api/client';
import { useSession } from '@/auth/session';
import { ZoomableImage } from '@/features/library/ZoomableImage';
import { captureText, commonText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { fileExists, previewUri } from '@/offline/files';
import { onlineNow, useOnline } from '@/offline/network';
import { Button, color, IconButton, Loading, Screen, space, Text } from '@/ui';
import { TopBar } from '@/ui/TopBar';

type Visit = { sessionId: string; eventId: string };
type Entry = Visit | { assetId: string };

/** Keep the bearer in request headers. On web own the object URL so we can
 * release the image when the technician changes photos or dismisses the viewer. */
async function remotePhoto(api: ApiClient, path: string, signal: AbortSignal): Promise<ImageSource> {
  const uri = api.url(path);
  const headers = api.headers({ Accept: 'image/jpeg, image/png' });
  if (Platform.OS !== 'web') return { uri, headers };
  const response = await fetch(uri, { headers, signal, cache: 'no-store', redirect: 'error' });
  if (!response.ok || !['image/jpeg', 'image/png'].includes(response.headers.get('Content-Type') ?? '')) {
    throw new Error('Photo unavailable');
  }
  const blob = await response.blob();
  if (signal.aborted) throw new Error('Photo closed');
  const url = URL.createObjectURL(blob);
  signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
  return { uri: url };
}

function Preview({ path, visit, label, retry }: { path: string; visit?: Visit; label: string; retry: () => void }) {
  const sessionId = visit?.sessionId;
  const eventId = visit?.eventId;
  const { api, refreshProfile } = useSession();
  const { outbox } = useData();
  const online = useOnline();
  const [source, setSource] = useState<ImageSource | null>(null);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    timer.current = setTimeout(() => {
      request.abort();
      setFailed(true);
    }, defaultTimeoutMs);
    async function open() {
      const file = sessionId && eventId && await outbox.visitPhoto(sessionId, eventId);
      if (signal.aborted) return;
      if (file && fileExists(file)) {
        setSource({ uri: previewUri(file) });
        return;
      }
      if (!onlineNow()) throw new Error('Offline');
      const image = await remotePhoto(api, path, signal);
      if (!signal.aborted) setSource(image);
    }
    open().catch(() => {
      if (signal.aborted) return;
      clearTimeout(timer.current);
      setFailed(true);
      if (onlineNow()) void refreshProfile().catch(() => undefined);
    });
    return () => {
      clearTimeout(timer.current);
      request.abort();
    };
  }, [api, eventId, outbox, path, refreshProfile, sessionId]);

  if (failed) {
    return (
      <View style={styles.center}>
        <Text align="center" accessibilityRole="alert">{online ? captureText.photoFailed : captureText.reconnect}</Text>
        <Button label={captureText.retryPhoto} icon="refresh" variant="secondary" disabled={!online} onPress={retry} />
      </View>
    );
  }
  if (!source) return <View style={styles.center}><Loading label={captureText.openingPhoto} /></View>;
  return (
    <ZoomableImage source={source} label={label} photo expanded onLoad={() => clearTimeout(timer.current)}
      onError={() => {
        clearTimeout(timer.current);
        setFailed(true);
        // Native image loaders hide the HTTP status. Check for expiry or
        // a required update through the regular authenticated client.
        if (source.headers && onlineNow()) void refreshProfile().catch(() => undefined);
      }} />
  );
}

export function PhotoModal({ children, close }: { children: ReactNode; close: () => void }) {
  return (
    <Modal visible animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      {children}
    </Modal>
  );
}

export function PhotoViewer({ entry, title, count = 1, close }: {
  entry: Entry;
  title: string;
  count?: number;
  close: () => void;
}) {
  const [number, setNumber] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const multiple = count > 1;
  const path = 'assetId' in entry
    ? `/v1/assets/${encodeURIComponent(entry.assetId)}/nameplate`
    : `/v1/sessions/${encodeURIComponent(entry.sessionId)}/events/${encodeURIComponent(entry.eventId)}/photos/${number}`;
  const label = title + (multiple ? ` ${commonText.position(number, count)}` : '');
  return (
    <GestureHandlerRootView style={styles.viewer}>
      <TopBar title={label} onBack={close} />
      <Screen scroll={false} topInset={false} contentStyle={styles.content} footer={
        <View style={styles.actions}>
          {multiple ? <IconButton icon="chevron-left" label={captureText.previous} tone="tinted" disabled={number === 1} onPress={() => setNumber(number - 1)} /> : null}
          <Button label={captureText.closePhoto} size="large" style={styles.close} onPress={close} />
          {multiple ? <IconButton icon="chevron-right" label={captureText.next} tone="tinted" disabled={number === count} onPress={() => setNumber(number + 1)} /> : null}
        </View>
      }>
        <Preview key={`${path}:${attempt}`} path={path} label={label}
          visit={'sessionId' in entry && number === 1 ? entry : undefined}
          retry={() => setAttempt(attempt + 1)} />
      </Screen>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  viewer: { flex: 1, backgroundColor: color.bg.canvas },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: space.lg },
  content: { flex: 1, paddingHorizontal: space.md, paddingVertical: 0 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  close: { flex: 1 },
});
