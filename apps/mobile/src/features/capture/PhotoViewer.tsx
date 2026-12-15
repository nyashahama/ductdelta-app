import type { ImageSource } from 'expo-image';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { defaultTimeoutMs, type ApiClient } from '@/api/client';
import { ApiError, describeError } from '@/api/errors';
import { useSession } from '@/auth/session';
import { ZoomableImage } from '@/features/library/ZoomableImage';
import { captureText, commonText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { fileExists, previewUri } from '@/offline/files';
import { onlineNow, useOnline } from '@/offline/network';
import { Button, color, IconButton, Loading, Screen, space, Text } from '@/ui';
import { AppModal } from '@/ui/AppModal';
import { TopBar } from '@/ui/TopBar';
import { useRetryLabel } from '@/ui/useRetryDelay';

type Visit = { sessionId: string; eventId: string };
type Entry = (Visit & ({ photo: number } | { expired: true })) | { assetId: string } | { previewUri: string };

/** Native image loaders hide HTTP status and Retry-After. Give the decoder
 * only the server's bounded preview, without writing a file to disk. */
async function remotePhoto(api: ApiClient, path: string, signal: AbortSignal): Promise<ImageSource> {
  const blob = await api.readPhoto(path, signal);
  if (Platform.OS !== 'web') {
    try {
      if (signal.aborted) throw new Error('Photo closed');
      return await new Promise<ImageSource>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === 'string'
          ? resolve({ uri: reader.result }) : reject(new Error('Invalid photo'));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    } finally {
      // React Native's Blob has an explicit release method.
      if ('close' in blob && typeof blob.close === 'function') blob.close();
    }
  }
  if (signal.aborted) throw new Error('Photo closed');
  const url = URL.createObjectURL(blob);
  signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
  return { uri: url };
}

function Preview({ path, local, visit, label, retry }: {
  path?: string; local?: string; visit?: Visit; label: string; retry: () => void;
}) {
  const sessionId = visit?.sessionId;
  const eventId = visit?.eventId;
  const { api } = useSession();
  const { outbox } = useData();
  const online = useOnline();
  const [source, setSource] = useState<ImageSource | null>(null);
  const [retryLabel, delayRetry] = useRetryLabel(path ?? '');
  const [failure, setFailure] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    timer.current = setTimeout(() => {
      request.abort();
      setFailure(captureText.photoFailed);
    }, defaultTimeoutMs);
    async function open() {
      if (local !== undefined) {
        setSource({ uri: local });
        return;
      }
      // An expired upload is local only. It has no confirmed event to fetch.
      const file = sessionId && eventId && await outbox.visitPhoto(sessionId, eventId, path ? 'queued' : 'expired');
      if (signal.aborted) return;
      if (file && fileExists(file)) {
        setSource({ uri: previewUri(file) });
        return;
      }
      if (!path || !onlineNow()) throw new Error('Photo unavailable');
      const image = await remotePhoto(api, path, signal);
      if (!signal.aborted) setSource(image);
    }
    open().catch(error => {
      if (signal.aborted) return;
      clearTimeout(timer.current);
      if (error instanceof ApiError && error.status === 429) {
        if (error.retryAfterSeconds) delayRetry(error.retryAfterSeconds);
        else return setFailure(describeError(error));
      }
      setFailure(captureText.photoFailed);
    });
    return () => {
      clearTimeout(timer.current);
      request.abort();
    };
  }, [api, delayRetry, eventId, local, outbox, path, sessionId]);

  if (failure) {
    const offline = !online && !!path;
    return (
      <View style={styles.center}>
        <Text align="center" accessibilityRole="alert">{offline ? captureText.reconnect : failure}</Text>
        <Button label={retryLabel ?? captureText.retryPhoto} icon="refresh" variant="secondary" disabled={offline || !!retryLabel} onPress={retry} />
      </View>
    );
  }
  if (!source) return <View style={styles.center}><Loading label={captureText.openingPhoto} /></View>;
  return (
    <ZoomableImage source={source} label={label} photo expanded onLoad={() => clearTimeout(timer.current)}
      onError={() => {
        clearTimeout(timer.current);
        setFailure(captureText.photoFailed);
      }} />
  );
}

export function PhotoModal({ children, close }: { children: ReactNode; close: () => void }) {
  return (
    <AppModal visible animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      {children}
    </AppModal>
  );
}

export function PhotoViewer({ entries, title, initial = 0, close }: {
  entries: readonly Entry[];
  title: string;
  initial?: number;
  close: () => void;
}) {
  const [index, setIndex] = useState(initial);
  const entry = entries[index]!;
  const count = entries.length;
  const [attempt, setAttempt] = useState(0);
  const multiple = count > 1;
  const path = 'previewUri' in entry || 'expired' in entry ? undefined : 'assetId' in entry
    ? `/v1/assets/${encodeURIComponent(entry.assetId)}/nameplate`
    : `/v1/sessions/${encodeURIComponent(entry.sessionId)}/events/${encodeURIComponent(entry.eventId)}/photos/${entry.photo}`;
  const label = title + (multiple ? ` ${commonText.position(index + 1, count)}` : '');
  return (
    <GestureHandlerRootView style={styles.viewer}>
      <TopBar title={label} onBack={close} />
      <Screen scroll={false} topInset={false} contentStyle={styles.content} footer={
        <View style={styles.actions}>
          {multiple ? <IconButton icon="chevron-left" label={captureText.previous} tone="tinted" disabled={index === 0} onPress={() => setIndex(index - 1)} /> : null}
          <Button label={captureText.closePhoto} size="large" style={styles.close} onPress={close} />
          {multiple ? <IconButton icon="chevron-right" label={captureText.next} tone="tinted" disabled={index === count - 1} onPress={() => setIndex(index + 1)} /> : null}
        </View>
      }>
        <Preview key={`${'expired' in entry ? entry.eventId : path}:${index}:${attempt}`} path={path} label={label}
          local={'previewUri' in entry ? entry.previewUri : undefined}
          visit={'sessionId' in entry && ('expired' in entry || entry.photo === 1) ? entry : undefined}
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
