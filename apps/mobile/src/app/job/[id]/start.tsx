import { useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Modal, StyleSheet, View } from 'react-native';

import { describeError } from '@/api/errors';
import { startSession } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import type { SessionWithEvents } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { FramedCamera } from '@/features/capture/FramedCamera';
import { uploadNow, type CapturedPhoto } from '@/features/capture/photo';
import { useJob } from '@/features/jobs/queries';
import { cardEvent } from '@/features/session/events';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, Button, Card, Chip, color, haptics, Icon, IconButton, Loading, Screen, SectionHeader, space, Text, TextField } from '@/ui';
import { equipmentName } from '@/ui/format';

const observations = ['Unit is running', 'Nothing runs', 'Outdoor fan off', 'Compressor not starting', 'Breaker tripped', 'Ice on the coil', 'Fault code on display', 'Thermostat blank'];
const maxPhotos = 3;

export default function StartDiagnosis() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { cache } = useData();
  const queryClient = useQueryClient();
  const online = useOnline();
  const job = useJob(id);
  const [symptom, setSymptom] = useState<string | null>(null);
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  const [camera, setCamera] = useState(false);
  const [stage, setStage] = useState<'idle' | 'photos' | 'starting'>('idle');
  const [error, setError] = useState<string | null>(null);

  if (!job.data) {
    return <Loading label="Loading job" />;
  }
  const text = symptom ?? job.data.reported_fault ?? '';

  function add(observation: string) {
    haptics.tap();
    const base = text.trim();
    setSymptom(base ? `${base.replace(/[.\s]+$/, '')}. ${observation}.` : `${observation}.`);
  }

  async function start() {
    const trimmed = text.trim();
    if (!trimmed || !job.data) {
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
        job_id: job.data.id,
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
      void queryClient.invalidateQueries({ queryKey: ['job', job.data.id] });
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

  const asset = job.data.asset;
  return (
    <>
      <Screen
        topInset={false}
        footer={
          <Button
            label={stage === 'photos' ? 'Sending photos…' : stage === 'starting' ? 'Starting…' : online ? 'Start diagnosis' : 'Needs a connection'}
            icon="play"
            size="large"
            block
            loading={stage !== 'idle'}
            disabled={!text.trim() || !online}
            onPress={start}
            testID="start-session"
          />
        }
      >
        {asset ? (
          <Card style={styles.unit}>
            <Icon name="hvac" size={26} tint={color.action.primary} />
            <View style={styles.flex}>
              <Text variant="headline">{equipmentName(asset)}</Text>
              <Text variant="footnote" tone="secondary">
                {[asset.site_name, asset.refrigerant, asset.has_manuals ? 'Manual on file' : 'No manual on file'].filter(Boolean).join(' · ')}
              </Text>
            </View>
          </Card>
        ) : null}
        {!online ? (
          <Banner tone="offline" title="You are offline">
            The assistant needs a connection to start. You can still close the job yourself from the job screen.
          </Banner>
        ) : null}
        <View style={styles.intro}>
          <Text variant="title2">What’s happening?</Text>
          <Text variant="callout" tone="secondary">
            Describe what you see and hear. DuctDelta suggests the first check.
          </Text>
        </View>
        <TextField label="Symptom" value={text} onChangeText={setSymptom} multiline maxLength={4000} placeholder="e.g. Rooftop unit runs but the supply air is warm" testID="symptom" />
        <View style={styles.chips}>
          {observations.map((o) => (
            <Chip key={o} label={o} icon="plus" onPress={() => add(o)} />
          ))}
        </View>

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
            <Button label="Add photo" variant="secondary" icon="camera-plus-outline" onPress={() => setCamera(true)} style={styles.addPhoto} />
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
  unit: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  flex: { flex: 1, gap: 2 },
  intro: { gap: space.xs, paddingTop: space.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md, alignItems: 'center' },
  photo: { width: 96, height: 96, borderRadius: 14, overflow: 'hidden' },
  photoImage: { width: '100%', height: '100%' },
  remove: { position: 'absolute', top: 2, right: 2 },
  addPhoto: { minHeight: 96, minWidth: 96 },
});
