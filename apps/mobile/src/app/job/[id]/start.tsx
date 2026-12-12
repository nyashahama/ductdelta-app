import { useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Keyboard, Modal, StyleSheet, useWindowDimensions, View } from 'react-native';

import { ApiError, describeError, retryableRead } from '@/api/errors';
import { startSession } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import type { SessionWithEvents } from '@/api/schemas';
import { useApi, useSignedIn } from '@/auth/session';
import { voiceSupported } from '@/config';
import { FramedCamera } from '@/features/capture/FramedCamera';
import { useTemporaryPhotos } from '@/features/capture/useTemporaryPhotos';
import { uploadNow, type CapturedPhoto } from '@/features/capture/photo';
import { carrySymptom } from '@/features/fix/repairDraftStore';
import { useJobScreen } from '@/features/jobs/useJobScreen';
import { VoiceIssue } from '@/features/jobs/VoiceIssue';
import { ManualHelp } from '@/features/library/ManualHelp';
import { cardEvent } from '@/features/session/events';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, haptics, Icon, IconButton, ListRow, PressableScale, Screen, SectionHeader, Sheet, space, Text, TextField } from '@/ui';
import { Photo } from '@/ui/Photo';
import { equipmentName } from '@/ui/format';

const maxPhotos = 3;

export default function StartDiagnosis() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { user } = useSignedIn();
  const { cache, store } = useData();
  const { height, width, fontScale } = useWindowDimensions();
  const narrow = width / fontScale < 300;
  const [handoff, setHandoff] = useState<'media' | 'changed' | 'failed' | { previous: string } | null>(null);
  const queryClient = useQueryClient();
  const online = useOnline();
  const [symptom, setSymptom] = useState<string | null>(null);
  const [audioKey, setAudioKey] = useState<string | null>(null);
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  useTemporaryPhotos(photos);
  const [camera, setCamera] = useState(false);
  const [stage, setStage] = useState<'idle' | 'photos' | 'starting' | 'opening'>('idle');
  const [error, setError] = useState<string | null>(null);

  const [conflict, setConflict] = useState(false);
  const active = useRef<AbortController | null>(null);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const { query, view, blocked } = useJobScreen(id, stage === 'idle' ? 'start' : undefined);
  useEffect(() => () => active.current?.abort(), []);
  if (!view) return blocked;
  const job = view.job;
  if (conflict || (confirmed && job.asset_id !== confirmed)) {
    return (
      <Screen topInset={false}>
        <Banner tone="unverified" title="Check the equipment">
          This job changed. Confirm the unit before starting a diagnosis.
        </Banner>
        <Button label="Review job" block testID="check-start-unit" onPress={() => {
          void query.refetch();
          router.dismissTo({ pathname: '/job/[id]', params: { id } });
        }} />
      </Screen>
    );
  }
  const text = symptom ?? job.reported_fault ?? '';

  async function start() {
    const trimmed = text.trim();
    const assetId = job.asset_id;
    if (!trimmed || !assetId || active.current || !online) return;
    const controller = new AbortController();
    active.current = controller;
    setConfirmed(assetId);
    setError(null);
    let submitted = false;
    try {
      setStage('photos');
      const keys: string[] = [];
      for (const photo of photos) {
        keys.push(await uploadNow(api, photo, controller.signal));
        if (controller.signal.aborted) return;
      }
      setStage('starting');
      submitted = true;
      const position = await startSession(api, {
        id: uuidv7(),
        job_id: job.id,
        expected_asset_id: assetId,
        symptom: trimmed,
        ...(audioKey ? { source: 'voice' as const, audio_key: audioKey } : { source: 'typed' as const }),
        ...(keys.length ? { photo_keys: keys } : {}),
      }, controller.signal);
      if (controller.signal.aborted) return;
      const session = position.session;
      const seeded: SessionWithEvents = {
        ...session,
        events: [position.event, position.card ? cardEvent(position.card) : undefined].filter((e) => e !== undefined),
      };
      // Show the step screen at once, then fetch the full history behind it
      // (a resumed session may already have steps).
      queryClient.setQueryData(['session', session.id], seeded);
      void cache.put('cached_sessions', session.id, seeded).catch(() => undefined);
      void queryClient.invalidateQueries({ queryKey: ['session', session.id] });
      void queryClient.invalidateQueries({ queryKey: ['job', job.id] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      haptics.success();
      router.replace({ pathname: '/session/[id]', params: { id: session.id } });
    } catch (e) {
      if (controller.signal.aborted) return;
      if (submitted && e instanceof ApiError && e.status === 409) {
        setConflict(true);
      } else if (submitted && retryableRead(e)) {
        // The first check can already exist when only the response was lost.
        const fresh = await query.refetch();
        if (controller.signal.aborted) return;
        const visit = fresh.data;
        const session = visit?.session;
        if (fresh.isSuccess && !visit?._offline && visit?.asset_id === assetId && session?.job_id === job.id &&
          (session.status === 'active' || session.status === 'concluded')) {
          void queryClient.invalidateQueries({ queryKey: ['jobs'] });
          router.replace({ pathname: '/session/[id]', params: { id: session.id } });
          return;
        }
        setError(describeError(e));
      } else {
        setError(describeError(e));
      }
      haptics.error();
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setStage('idle');
    }
  }

  const asset = job.asset;
  const previous = handoff && typeof handoff === 'object' ? handoff.previous : null;

  function openReport() {
    setHandoff(null);
    router.push({ pathname: '/job/[id]/close', params: { id } });
  }

  async function manualReport() {
    if (!asset || active.current) return;
    Keyboard.dismiss();
    if (!handoff && (photos.length || audioKey)) {
      setHandoff('media');
      return;
    }
    if (!text.trim() || text.trim() === job.reported_fault?.trim()) return openReport();
    const controller = new AbortController();
    active.current = controller;
    setStage('opening');
    try {
      const saved = await carrySymptom(store, user.id, job.id, asset.id, asset.refrigerant ?? null, text, previous ?? undefined);
      if (controller.signal.aborted) return;
      if (saved.kind === 'choose') return setHandoff({ previous: saved.previous });
      if (saved.kind !== 'ready') return setHandoff(saved.kind === 'changed' ? 'changed' : 'failed');
      queryClient.removeQueries({ queryKey: ['repair-draft', user.id, { kind: 'job', id: job.id }], type: 'inactive' });
      openReport();
    } catch {
      if (!controller.signal.aborted) setHandoff('failed');
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setStage('idle');
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: narrow && asset?.site_name ? 'Confirm issue' : asset?.site_name ?? 'Start diagnosis' }} />
      <Screen
        topInset={false}
        secondaryAction={asset ? <Button label="Close without diagnosis" variant="quiet" block disabled={stage !== 'idle'} loading={stage === 'opening'} onPress={() => void manualReport()} /> : null}
        footer={
          <Button
            label={stage === 'photos' ? 'Sending photos' : stage === 'starting' ? 'Finding a check' : narrow ? 'Find first check' : 'Find the first check'}
            iconRight="arrow-right"
            size="large"
            block
            loading={stage === 'photos' || stage === 'starting'}
            disabled={!text.trim() || !online || stage === 'opening'}
            onPress={start}
            testID="start-session"
          />
        }
      >
        {asset?.has_manuals && height >= 700 && fontScale <= 1.2 ? <Photo kind="unit" style={styles.hero} /> : null}
        {!online ? (
          <Banner tone="offline" title="You are offline">
            The assistant needs a connection to start. You can still record the repair yourself.
          </Banner>
        ) : null}
        {online && asset && !asset.has_manuals && <ManualHelp warning disabled={stage !== 'idle'} />}
        <Text variant={narrow ? 'headline' : height < 640 ? 'title2' : 'display'} accessibilityRole="header">
          {narrow && asset?.site_name ? asset.site_name : 'Confirm the issue'}
        </Text>
        <TextField label="Reported symptom" value={text} editable={stage === 'idle'}
          onChangeText={value => { setConfirmed(job.asset_id ?? null); setSymptom(value); }} multiline maxLength={4000} placeholder="Describe what you see and hear" testID="symptom" style={styles.symptom} />
        {audioKey ? (
          <ListRow icon="microphone-outline" title="Recording attached" subtitle="Remove recording and keep the text"
            onPress={stage === 'idle' ? () => setAudioKey(null) : undefined} />
        ) : voiceSupported && job.asset_id ? (
          <VoiceIssue key={job.asset_id} job={id} unit={job.asset_id} issue={text}
            disabled={!online || stage !== 'idle' || camera} onConflict={() => setConflict(true)}
            onUse={(value, key) => { setConfirmed(job.asset_id ?? null); setSymptom(value); setAudioKey(key); }} />
        ) : null}
        {asset ? (
          <ListRow
            icon="layers-outline"
            title={equipmentName(asset) || 'Equipment'}
            subtitle={[asset.serial, asset.has_manuals ? 'Manual on file' : !online && 'No matching manual'].filter(Boolean).join(' · ')}
            onPress={stage === 'idle' ? () => router.push({ pathname: '/asset/[id]', params: { id: asset.id } }) : undefined}
          />
        ) : null}
        <SectionHeader title="Photos" action={<Text variant="footnote" tone="muted">Optional</Text>} />
        <View style={styles.photos}>
          {photos.map((photo) => (
            <View key={photo.localRef} style={styles.photo}>
              <Image source={{ uri: photo.previewUri }} style={styles.photoImage} contentFit="cover" accessibilityLabel="Fault photo" />
              <View style={styles.remove}>
                <IconButton icon="close" label="Remove photo" tone="inverse" disabled={stage !== 'idle'} onPress={() => setPhotos((list) => list.filter((p) => p !== photo))} />
              </View>
            </View>
          ))}
          {photos.length < maxPhotos ? (
            <PressableScale disabled={stage !== 'idle'} onPress={() => { Keyboard.dismiss(); setConfirmed(job.asset_id ?? null); setCamera(true); }} accessibilityRole="button" accessibilityLabel="Add photo" style={styles.addPhoto}>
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
      <Sheet visible={!!handoff} onClose={() => setHandoff(null)}
        title={previous ? 'Which symptom should the report use?' : handoff === 'media' ? 'Continue without attachments?' :
          handoff === 'changed' ? 'Check the previous draft' : 'Could not save the symptom'}>
        {previous ? (
          <>
            <SectionHeader title="Saved symptom" />
            <Text selectable>{previous}</Text>
            <SectionHeader title="Latest symptom" />
            <Text selectable>{text.trim()}</Text>
            <Button label="Use latest symptom" loading={stage === 'opening'} onPress={() => void manualReport()} />
            <Button label="Keep saved symptom" variant="secondary" disabled={stage !== 'idle'} onPress={openReport} />
          </>
        ) : handoff === 'changed' ? (
          <>
            <Text>The saved report is for another unit. Your latest symptom is still here.</Text>
            <Button label="Review saved draft" onPress={openReport} />
          </>
        ) : (
          <>
            <Text>{handoff === 'media'
              ? 'The report can use the symptom text. Photos and recordings are only sent with a diagnosis.'
              : 'Your changes are still here. Check storage on this phone and try again.'}</Text>
            <Button label={handoff === 'media' ? 'Continue to report' : 'Try again'} loading={stage === 'opening'} onPress={() => void manualReport()} />
          </>
        )}
        <Button label="Back to the issue" variant="quiet" disabled={stage !== 'idle'} onPress={() => setHandoff(null)} />
      </Sheet>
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
