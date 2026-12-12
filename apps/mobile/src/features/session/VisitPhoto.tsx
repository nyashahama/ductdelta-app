import type { ImageSource } from 'expo-image';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, Platform, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { defaultTimeoutMs, type ApiClient } from '@/api/client';
import { useSession } from '@/auth/session';
import { ZoomableImage } from '@/features/library/ZoomableImage';
import { useData } from '@/offline/DataProvider';
import { fileExists, previewUri } from '@/offline/files';
import { onlineNow, useOnline } from '@/offline/network';
import { Button, color, IconButton, Loading, Screen, Sheet, space, Text } from '@/ui';
import { TopBar } from '@/ui/TopBar';

type Entry = { sessionId: string; eventId: string };
type Photo = { eventId: string; kind: 'fault' | 'visit' | 'step'; count?: number };
const titles = { fault: 'Fault photo', visit: 'Visit photo', step: 'Step photo' };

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

function Preview({ sessionId, eventId, number, label, retry }: Entry & { number: number; label: string; retry: () => void }) {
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
      const file = number === 1 && await outbox.visitPhoto(sessionId, eventId);
      if (signal.aborted) return;
      if (file && fileExists(file)) {
        setSource({ uri: previewUri(file) });
        return;
      }
      if (!onlineNow()) throw new Error('Offline');
      const path = `/v1/sessions/${encodeURIComponent(sessionId)}/events/${encodeURIComponent(eventId)}/photos/${number}`;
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
  }, [api, eventId, number, outbox, refreshProfile, sessionId]);

  if (failed) {
    return (
      <View style={styles.center}>
        <Text align="center" accessibilityRole="alert">{online ? 'Could not open this photo.' : 'Reconnect to view this photo.'}</Text>
        <Button label="Retry photo" icon="refresh" variant="secondary" disabled={!online} onPress={retry} />
      </View>
    );
  }
  if (!source) return <View style={styles.center}><Loading label="Opening photo" /></View>;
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

const ShowPhoto = createContext<((photo: Photo) => void) | null>(null);

export function VisitPhoto({ eventId, kind, count = 1 }: Photo) {
  const show = useContext(ShowPhoto);
  if (!show) throw new Error('VisitPhoto must be inside VisitGallery');
  return (
    <Button label={`View ${kind} photo${count > 1 ? 's' : ''}`} icon="image-outline" variant="secondary"
      onPress={() => show({ eventId, kind, count })} />
  );
}

/** Use one modal for the entire log, including its photo detail. Closing
 * a photo restores the existing scroll position and expanded steps. */
export function VisitGallery({ sessionId, log, children }: {
  sessionId: string;
  log?: { visible: boolean; onClose: () => void; subtitle: string };
  children: ReactNode;
}) {
  const [photo, setPhoto] = useState<Photo | null>(null);
  const close = () => setPhoto(null);
  const content = <ShowPhoto.Provider value={setPhoto}>{children}</ShowPhoto.Provider>;
  const detail = photo ? <Viewer {...photo} sessionId={sessionId} close={close} /> : null;
  if (log) {
    return (
      <Sheet {...log} title="Visit log" detail={detail ? { content: detail, onClose: close } : undefined}>
        {content}
      </Sheet>
    );
  }
  return (
    <>
      {content}
      {detail ? (
        <Modal visible animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
          {detail}
        </Modal>
      ) : null}
    </>
  );
}

function Viewer({ sessionId, eventId, kind, count = 1, close }: Photo & { sessionId: string; close: () => void }) {
  const [number, setNumber] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const multiple = count > 1;
  const label = titles[kind] + (multiple ? ` ${number} of ${count}` : '');
  return (
    <GestureHandlerRootView style={styles.viewer}>
      <TopBar title={label} onBack={close} />
      <Screen scroll={false} topInset={false} contentStyle={styles.content} footer={
        <View style={styles.actions}>
          {multiple ? <IconButton icon="chevron-left" label="Previous photo" tone="tinted" disabled={number === 1} onPress={() => setNumber(number - 1)} /> : null}
          <Button label="Close photo" size="large" style={styles.close} onPress={close} />
          {multiple ? <IconButton icon="chevron-right" label="Next photo" tone="tinted" disabled={number === count} onPress={() => setNumber(number + 1)} /> : null}
        </View>
      }>
        <Preview key={`${eventId}:${number}:${attempt}`} sessionId={sessionId} eventId={eventId} number={number} label={label}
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
