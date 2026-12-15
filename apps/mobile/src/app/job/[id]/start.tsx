import { useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { router, Stack, useIsFocused, useLocalSearchParams, usePreventRemove } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Keyboard, StyleSheet, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';

import { ApiError, describeError, retryableRead } from '@/api/errors';
import { startSession } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import { useApi, useSignedIn } from '@/auth/session';
import { voiceSupported } from '@/config';
import { CameraModal } from '@/features/capture/CameraModal';
import { FramedCamera } from '@/features/capture/FramedCamera';
import { useTemporaryPhotos } from '@/features/capture/useTemporaryPhotos';
import { uploadNow, type CapturedPhoto } from '@/features/capture/photo';
import { carrySymptom } from '@/features/fix/repairDraftStore';
import { useJobScreen } from '@/features/jobs/useJobScreen';
import { VoiceIssue } from '@/features/jobs/VoiceIssue';
import { ManualHelp } from '@/features/library/ManualHelp';
import { captureText, commonText, errorText, jobText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { rememberSessionStart } from '@/offline/receipts';
import { Banner, Button, color, haptics, Icon, IconButton, ListRow, PressableScale, Screen, SectionHeader, Sheet, space, Text, TextField, useToast } from '@/ui';
import { Photo } from '@/ui/Photo';
import { equipmentName } from '@/ui/format';
import { useRetryLabel } from '@/ui/useRetryDelay';

const maxPhotos = 3;
// The service can sweep an unclaimed upload 24 hours after issuing its slot.
const unclaimedMs = 24 * 60 * 60 * 1000;
type SentPhoto = { key: string; scope: string; started: number };

export default function StartDiagnosis() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { user } = useSignedIn();
  const { store } = useData();
  const { height, width, fontScale } = useWindowDimensions();
  const narrow = width / fontScale < 300;
  const [handoff, setHandoff] = useState<'media' | 'changed' | 'failed' | { previous: string } | null>(null);
  const queryClient = useQueryClient();
  const online = useOnline();
  const [symptom, setSymptom] = useState<string | null>(null);
  const [audioKey, setAudioKey] = useState<string | null>(null);
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  useTemporaryPhotos(photos);
  // A retake is a new object even if it has the same name and position.
  const sentPhotos = useRef(new WeakMap<CapturedPhoto, SentPhoto>());
  const [camera, setCamera] = useState(false);
  const [stage, setStage] = useState<'idle' | 'photos' | 'starting' | 'opening'>('idle');
  const [error, setError] = useState<string | null>(null);

  const [retryLabel, delayRetry] = useRetryLabel(id);
  const scroller = useRef<ScrollViewInstance>(null);
  const [conflict, setConflict] = useState(false);
  const active = useRef<AbortController | null>(null);
  const uploading = useRef<AbortController | null>(null);
  const [photoNumber, setPhotoNumber] = useState(1);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const { query, view, blocked } = useJobScreen(id, stage === 'idle' ? 'start' : undefined);
  useEffect(() => () => active.current?.abort(), []);
  const focused = useIsFocused();
  const toast = useToast();
  const [exit, setExit] = useState<{ repeat: () => void } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const unitChanged = conflict || (!!confirmed && view?.job.asset_id !== confirmed);
  const hasMedia = !!audioKey || photos.length > 0;
  const edited = hasMedia || (symptom !== null && symptom.trim() !== (view?.job.reported_fault ?? '').trim());
  // A report can close the job above this form. Only the visible issue
  // should ask about unsent changes, while the technician still has access.
  const protect = focused && !!view && !unitChanged && !leaving && (edited || stage !== 'idle');
  const allowExit = usePreventRemove(protect, ({ repeat }) => {
    if (camera) return setCamera(false);
    if (uploading.current) return stopPhotos();
    if (active.current) {
      toast(stage === 'opening' ? jobText.savingSymptom : jobText.startingDiagnosis, 'info');
      return;
    }
    if (handoff) return setHandoff(null);
    Keyboard.dismiss();
    setExit({ repeat });
  });

  // Cancelling only applies to uploads. Once the start request is sent, a
  // lost reply may still mean that the next check exists on the server.
  function stopPhotos() {
    const current = uploading.current;
    if (!current || current !== active.current) return;
    uploading.current = null;
    active.current = null;
    current.abort();
    setStage('idle');
    toast(jobText.stopped, 'info');
  }

  function openSession(sessionId: string) {
    setLeaving(true);
    allowExit();
    router.replace({ pathname: '/session/[id]', params: { id: sessionId } });
  }

  function discard() {
    if (!exit || active.current) return;
    setLeaving(true);
    setExit(null);
    exit.repeat();
  }

  if (!view) return blocked;
  const job = view.job;
  if (unitChanged) {
    return (
      <Screen topInset={false}>
        <Banner tone="unverified" title={jobText.checkEquipment}>
          {jobText.changedEquipment}
        </Banner>
        <Button label={jobText.review} block testID="check-start-unit" onPress={() => {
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
    if (!trimmed || !assetId || active.current || retryLabel || !online) return;
    Keyboard.dismiss();
    const controller = new AbortController();
    active.current = controller;
    setConfirmed(assetId);
    setError(null);
    let submitted = false;
    try {
      const keys: string[] = [];
      const scope = `${user.id}:${job.id}:${assetId}`;
      for (const photo of photos) {
        const sent = sentPhotos.current.get(photo);
        const started = Date.now();
        if (sent?.scope === scope && started >= sent.started && started - sent.started < unclaimedMs) {
          keys.push(sent.key);
          continue;
        }
        uploading.current = controller;
        setPhotoNumber(keys.length + 1);
        setStage('photos');
        const key = await uploadNow(api, photo, controller.signal);
        if (controller.signal.aborted) return;
        sentPhotos.current.set(photo, { key, scope, started });
        keys.push(key);
      }
      uploading.current = null;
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
      const result = await rememberSessionStart(queryClient, store, user.id, job, position, controller.signal);
      if (controller.signal.aborted) return;
      if (result === 'changed') {
        void queryClient.invalidateQueries({ queryKey: ['job', job.id] });
        void queryClient.invalidateQueries({ queryKey: ['jobs'] });
        setLeaving(true);
        allowExit();
        toast(jobText.changedVisit, 'warning', 'next');
        router.dismissTo({ pathname: '/job/[id]', params: { id: job.id } });
        return;
      }
      if (result === 'storage') {
        toast(jobText.localSaveFailed, 'warning', 'next');
      }
      void queryClient.invalidateQueries({ queryKey: ['session', session.id] });
      void queryClient.invalidateQueries({ queryKey: ['job', job.id] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      haptics.success();
      openSession(session.id);
    } catch (e) {
      if (controller.signal.aborted) return;
      // An interrupted transfer or a rate limit leaves completed uploads
      // alone. Other start errors may mean the keys were rejected or used.
      if (submitted && !(e instanceof ApiError && e.status === 429)) sentPhotos.current = new WeakMap();
      if (submitted && e instanceof ApiError && e.status === 409) {
        setConflict(true);
      } else if (e instanceof ApiError && e.status === 429) {
        // A refused request never reached the job. Keep the form open.
        if (e.retryAfterSeconds) delayRetry(e.retryAfterSeconds);
        setError(e.retryAfterSeconds ? errorText.rateLimitForm : describeError(e));
      } else if (submitted && retryableRead(e)) {
        // The first check can already exist when only the response was lost.
        const fresh = await query.refetch();
        if (controller.signal.aborted) return;
        const visit = fresh.data;
        const session = visit?.session;
        if (fresh.isSuccess && !visit?._offline && visit?.asset_id === assetId && session?.job_id === job.id &&
          (session.status === 'active' || session.status === 'concluded')) {
          void queryClient.invalidateQueries({ queryKey: ['jobs'] });
          openSession(session.id);
          return;
        }
        setError(describeError(e));
      } else {
        setError(describeError(e));
      }
      haptics.error();
    } finally {
      if (active.current === controller) {
        uploading.current = null;
        active.current = null;
        if (!controller.signal.aborted) setStage('idle');
      }
    }
  }

  const asset = job.asset;
  const startLabel = stage === 'photos' ? captureText.sendingPhoto(photoNumber, photos.length)
    : stage === 'starting' ? jobText.findingCheck
      : retryLabel ?? (narrow ? jobText.findCheckShort : jobText.findCheck);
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
      const saved = await carrySymptom(store, user.id, job, asset.id, asset.refrigerant ?? null, text, previous ?? undefined);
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
      <Stack.Screen options={{ title: narrow && asset?.site_name ? jobText.confirmIssue : asset?.site_name ?? commonText.startDiagnosis }} />
      <Screen
        scrollProps={{ ref: scroller }}
        topInset={false}
        secondaryAction={stage === 'photos' ? (
          <Button label={jobText.stopPhotos} variant="secondary" block onPress={stopPhotos} />
        ) : asset ? (
          <Button label={commonText.closeManual} variant="quiet" block disabled={stage !== 'idle'}
            loading={stage === 'opening'} onPress={() => void manualReport()} />
        ) : null}
        footer={
          <Button
            label={startLabel}
            iconRight={stage === 'photos' || retryLabel ? undefined : 'arrow-right'}
            size="large"
            block
            loading={stage === 'starting'}
            disabled={!text.trim() || !online || !!retryLabel || stage !== 'idle'}
            onPress={start}
            testID="start-session"
          />
        }
      >
        {asset?.has_manuals && height >= 700 && fontScale <= 1.2 ? <Photo kind="unit" style={styles.hero} /> : null}
        {!online ? (
          <Banner tone="offline" title={commonText.youAreOffline}>
            {jobText.startOffline}
          </Banner>
        ) : null}
        {online && asset && !asset.has_manuals && <ManualHelp warning disabled={stage !== 'idle'} />}
        <Text variant={narrow ? 'headline' : height < 640 ? 'title2' : 'display'} accessibilityRole="header">
          {narrow && asset?.site_name ? asset.site_name : jobText.confirmIssueTitle}
        </Text>
        <TextField label={commonText.reportedSymptom} value={text} editable={stage === 'idle'}
          onChangeText={value => { setConfirmed(job.asset_id ?? null); setSymptom(value); }} multiline maxLength={4000} placeholder={jobText.describe} testID="symptom" style={styles.symptom} />
        {audioKey ? (
          <ListRow icon="microphone-outline" title={jobText.attachedVoice} subtitle={jobText.removeVoice}
            onPress={stage === 'idle' ? () => setAudioKey(null) : undefined} />
        ) : voiceSupported && job.asset_id ? (
          <VoiceIssue key={job.asset_id} job={id} unit={job.asset_id} issue={text}
            disabled={!online || stage !== 'idle' || camera} onConflict={() => setConflict(true)}
            onUse={(value, key) => { setConfirmed(job.asset_id ?? null); setSymptom(value); setAudioKey(key); }} />
        ) : null}
        {asset ? (
          <ListRow
            icon="layers-outline"
            title={equipmentName(asset) || commonText.equipment}
            subtitle={[asset.serial, asset.has_manuals ? jobText.manualOnFile : !online && jobText.noMatchingManual].filter(Boolean).join(' · ')}
            onPress={stage === 'idle' ? () => router.push({ pathname: '/asset/[id]', params: { id: asset.id } }) : undefined}
          />
        ) : null}
        <SectionHeader title={commonText.photos} action={<Text variant="footnote" tone="muted">{commonText.optional}</Text>} />
        <View style={styles.photos}>
          {photos.map((photo) => (
            <View key={photo.localRef} style={styles.photo}>
              <Image cachePolicy="none" source={{ uri: photo.previewUri }} style={styles.photoImage} contentFit="cover" accessibilityLabel={captureText.faultPhoto} />
              <View style={styles.remove}>
                <IconButton icon="close" label={captureText.removePhoto} tone="inverse" disabled={stage !== 'idle'} onPress={() => setPhotos((list) => list.filter((p) => p !== photo))} />
              </View>
            </View>
          ))}
          {photos.length < maxPhotos ? (
            <PressableScale disabled={stage !== 'idle'} onPress={() => { Keyboard.dismiss(); setConfirmed(job.asset_id ?? null); setCamera(true); }} accessibilityRole="button" accessibilityLabel={captureText.addPhoto} style={styles.addPhoto}>
              <Icon name="camera-plus-outline" size={22} tint={color.action.primary} />
              <Text variant="subhead" tone="action">{captureText.addPhoto}</Text>
            </PressableScale>
          ) : null}
        </View>
        <Text variant="footnote" tone="muted">
          {jobText.photoHint}
        </Text>
        {error ? <Banner tone="danger" revealIn={scroller}>{error}</Banner> : null}
      </Screen>
      <Sheet visible={!!exit} onClose={() => setExit(null)} title={jobText.discardIssue}
        footer={<>
          <Button label={commonText.keepEditing} size="large" block onPress={() => setExit(null)} />
          <Button label={commonText.discardChanges} variant="danger" block onPress={discard} />
        </>}>
        <Text>{hasMedia
          ? jobText.discardMedia
          : jobText.discardSymptom}</Text>
      </Sheet>
      <Sheet visible={!!handoff} onClose={() => setHandoff(null)}
        title={previous ? jobText.chooseSymptom : handoff === 'media' ? jobText.continueWithoutMedia :
          handoff === 'changed' ? jobText.checkDraft : jobText.saveSymptomFailed}>
        {previous ? (
          <>
            <SectionHeader title={jobText.savedSymptom} />
            <Text selectable>{previous}</Text>
            <SectionHeader title={jobText.latestSymptom} />
            <Text selectable>{text.trim()}</Text>
            <Button label={jobText.useLatestSymptom} loading={stage === 'opening'} onPress={() => void manualReport()} />
            <Button label={jobText.keepSavedSymptom} variant="secondary" disabled={stage !== 'idle'} onPress={openReport} />
          </>
        ) : handoff === 'changed' ? (
          <>
            <Text>{jobText.earlierReport}</Text>
            <Button label={jobText.reviewDraft} onPress={openReport} />
          </>
        ) : (
          <>
            <Text>{handoff === 'media'
              ? jobText.attachmentsLost
              : jobText.symptomFailed}</Text>
            <Button label={handoff === 'media' ? jobText.continueReport : commonText.tryAgain} loading={stage === 'opening'} onPress={() => void manualReport()} />
          </>
        )}
        <Button label={jobText.backToIssue} variant="quiet" disabled={stage !== 'idle'} onPress={() => setHandoff(null)} />
      </Sheet>
      <CameraModal visible={camera} onClose={() => setCamera(false)}>
        <FramedCamera
          title={captureText.faultPhoto}
          hint={jobText.showFault}
          aspect={1}
          onCaptured={(photo) => {
            setPhotos((list) => [...list, photo].slice(0, maxPhotos));
            setCamera(false);
          }}
          onClose={() => setCamera(false)}
        />
      </CameraModal>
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
