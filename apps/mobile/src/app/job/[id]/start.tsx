import { useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Modal, StyleSheet, View } from 'react-native';

import { describeError } from '@/api/errors';
import { startSession } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import type { SessionWithEvents } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { FramedCamera } from '@/features/capture/FramedCamera';
import { uploadNow, type CapturedPhoto } from '@/features/capture/photo';
import { useJobScreen } from '@/features/jobs/useJobScreen';
import { cardEvent } from '@/features/session/events';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, haptics, Icon, IconButton, ListRow, PressableScale, Screen, SectionHeader, space, Text, TextField } from '@/ui';
import { Photo } from '@/ui/Photo';
import { equipmentName } from '@/ui/format';

const maxPhotos = 3;

export default function StartDiagnosis() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { cache } = useData();
  const queryClient = useQueryClient();
  const online = useOnline();
  const [symptom, setSymptom] = useState<string | null>(null);
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  const [camera, setCamera] = useState(false);
  const [stage, setStage] = useState<'idle' | 'photos' | 'starting'>('idle');
  const [error, setError] = useState<string | null>(null);

  const { view, blocked } = useJobScreen(id, stage === 'idle' ? 'start' : undefined);
  if (!view) return blocked;
  const job = view.job;
  const text = symptom ?? job.reported_fault ?? '';

  async function start() {
    const trimmed = text.trim();
    if (!trimmed || stage !== 'idle' || !online) {
      return;
    }
    setError(null);
    try {
      setStage('photos');
      const keys: string[] = [];
      for (const photo of photos) {
        keys.push(await uploadNow(api, photo));
      }
      setStage('starting');
      const position = await startSession(api, {
        id: uuidv7(),
        job_id: job.id,
        symptom: trimmed,
        source: 'typed',
        ...(keys.length ? { photo_keys: keys } : {}),
      });
      const session = position.session;
      const seeded: SessionWithEvents = {
        ...session,
        events: [position.event, position.card ? cardEvent(position.card) : undefined].filter((e) => e !== undefined),
      };
      // Show the step screen at once, then fetch the full history behind it
      // (a resumed session may already have steps).
      queryClient.setQueryData(['session', session.id], seeded);
      void cache.put('cached_sessions', session.id, seeded);
      void queryClient.invalidateQueries({ queryKey: ['session', session.id] });
      void queryClient.invalidateQueries({ queryKey: ['job', job.id] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      haptics.success();
      router.replace({ pathname: '/session/[id]', params: { id: session.id } });
    } catch (e) {
      setError(describeError(e));
      haptics.error();
    } finally {
      setStage('idle');
    }
  }

  const asset = job.asset;
  return (
    <>
      <Stack.Screen options={{ title: asset?.site_name ?? 'Start diagnosis' }} />
      <Screen
        topInset={false}
        footer={
          <>
            <Button
              label={stage === 'photos' ? 'Sending photos' : stage === 'starting' ? 'Finding a check' : 'Find the first check'}
              iconRight="arrow-right"
              size="large"
              block
              loading={stage !== 'idle'}
              disabled={!text.trim() || !online}
              onPress={start}
              testID="start-session"
            />
            {asset ? <Button label="Close without diagnosis" variant="quiet" block disabled={stage !== 'idle'} onPress={() => router.push({ pathname: '/job/[id]/close', params: { id } })} /> : null}
          </>
        }
      >
        {asset ? <Photo kind="unit" style={styles.hero} /> : null}
        {!online ? (
          <Banner tone="offline" title="You are offline">
            The assistant needs a connection to start. You can still record the repair yourself.
          </Banner>
        ) : null}
        <Text variant="display" accessibilityRole="header">Confirm the issue</Text>
        <TextField label="Reported symptom" value={text} onChangeText={setSymptom} multiline maxLength={4000} placeholder="Describe what you see and hear" testID="symptom" style={styles.symptom} />
        {asset ? (
          <ListRow
            icon="layers-outline"
            title={equipmentName(asset) || 'Equipment'}
            subtitle={[asset.serial, asset.has_manuals ? 'Manual on file' : 'No matching manual'].filter(Boolean).join(' · ')}
            onPress={() => router.push({ pathname: '/asset/[id]', params: { id: asset.id } })}
          />
        ) : null}
        <SectionHeader title="Photos" action={<Text variant="footnote" tone="muted">Optional</Text>} />
        <View style={styles.photos}>
          {photos.map((photo) => (
            <View key={photo.localRef} style={styles.photo}>
              <Image source={{ uri: photo.previewUri }} style={styles.photoImage} contentFit="cover" accessibilityLabel="Fault photo" />
              <View style={styles.remove}>
                <IconButton icon="close" label="Remove photo" tone="inverse" size={36} onPress={() => setPhotos((list) => list.filter((p) => p !== photo))} />
              </View>
            </View>
          ))}
          {photos.length < maxPhotos ? (
            <PressableScale onPress={() => setCamera(true)} accessibilityRole="button" accessibilityLabel="Add photo" style={styles.addPhoto}>
              <Icon name="camera-plus-outline" size={22} tint={color.action.primary} />
              <Text variant="subhead" tone="action">Add photo</Text>
            </PressableScale>
          ) : null}
        </View>
        <Text variant="footnote" tone="muted">
          A fault code on the display or a burnt part helps the first step.
        </Text>
        {error ? <Banner tone="danger">{error}</Banner> : null}
      </Screen>
      <Modal visible={camera} animationType="slide" presentationStyle="fullScreen" onRequestClose={() => setCamera(false)} statusBarTranslucent>
        <FramedCamera
          title="Fault photo"
          hint="Show the fault display or the problem"
          aspect={1}
          onCaptured={(photo) => {
            setPhotos((list) => [...list, photo].slice(0, maxPhotos));
            setCamera(false);
          }}
          onClose={() => setCamera(false)}
        />
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  hero: { width: '100%', height: 158, borderRadius: 20, overflow: 'hidden' },
  symptom: { minHeight: 86, backgroundColor: color.bg.surface, borderColor: color.border.subtle },
  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md, alignItems: 'center' },
  photo: { width: 96, height: 96, borderRadius: 14, overflow: 'hidden' },
  photoImage: { width: '100%', height: '100%' },
  remove: { position: 'absolute', top: 2, right: 2 },
  addPhoto: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: space.sm },
});
