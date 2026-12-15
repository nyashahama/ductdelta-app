import { useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { router, Stack, useIsFocused, useLocalSearchParams, usePreventRemove } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Keyboard, StyleSheet, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';

import { ApiError, describeError, retryableRead } from '@/api/errors';
import { startSession } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import type { Session } from '@/api/schemas';
import { useApi, useSignedIn } from '@/auth/session';
import { voiceSupported } from '@/config';
import { CameraModal } from '@/features/capture/CameraModal';
import { FramedCamera } from '@/features/capture/FramedCamera';
import { useTemporaryPhotos } from '@/features/capture/useTemporaryPhotos';
import { uploadNow, type CapturedPhoto } from '@/features/capture/photo';
import { carrySymptom } from '@/features/fix/repairDraftStore';
import { IssueReview } from '@/features/jobs/IssueReview';
import { issueObservations } from '@/features/jobs/issueObservations';
import { sessionRestriction } from '@/features/jobs/jobView';
import { useJobScreen } from '@/features/jobs/useJobScreen';
import { VoiceIssue } from '@/features/jobs/VoiceIssue';
import { ManualHelp } from '@/features/library/ManualHelp';
import { captureText, commonText, errorText, jobText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { rememberSessionStart } from '@/offline/receipts';
import { Banner, Button, color, haptics, Icon, IconButton, ListRow, Loading, PressableScale, Screen, SectionHeader, Sheet, space, Text, TextField, useToast } from '@/ui';
import { Photo } from '@/ui/Photo';
import { equipmentName } from '@/ui/format';
import { useRetryLabel } from '@/ui/useRetryDelay';

const maxPhotos = 3;
// The service can sweep an unclaimed upload 24 hours after issuing its slot.
const unclaimedMs = 24 * 60 * 60 * 1000;
type SentPhoto = { key: string; scope: string; started: number };
type Attempt = { id: string; fingerprint: string; keys: ReadonlyMap<CapturedPhoto, string> };

export default function StartDiagnosis() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { user } = useSignedIn();
  const { store, engine } = useData();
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
  const [stage, setStage] = useState<'idle' | 'photos' | 'starting' | 'opening' | 'logging'>('idle');
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [resumed, setResumed] = useState<Session | null>(null);
  const [logFailed, setLogFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [retryLabel, delayRetry] = useRetryLabel(id);
  const scroller = useRef<ScrollViewInstance>(null);
  const [conflict, setConflict] = useState<'start' | 'voice' | null>(null);
  const active = useRef<AbortController | null>(null);
  const uploading = useRef<AbortController | null>(null);
  const [photoNumber, setPhotoNumber] = useState(1);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [voiceUnit, setVoiceUnit] = useState<string | null>(null);
  const editingUnit = confirmed ?? voiceUnit;
  const { query, view, blocked, rows = [] } = useJobScreen(id, stage === 'idle' ? 'start' : undefined, editingUnit);
  useEffect(() => () => active.current?.abort(), []);
  const focused = useIsFocused();
  const toast = useToast();
  const [exit, setExit] = useState<{ repeat: () => void } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const session = view?.job.session;
  const current = resumed ?? (session?.status === 'active' || session?.status === 'concluded' ? session : null);
  const unitChanged = conflict === 'start' || (conflict === 'voice' && !current) ||
    (!!editingUnit && view?.job.asset_id !== editingUnit);
  const hasMedia = !!audioKey || photos.length > 0;
  const edited = hasMedia || (symptom !== null && symptom.trim() !== (view?.job.reported_fault ?? '').trim());
  // A report can close the job above this form. Only the visible issue
  // should ask about unsent changes, while the technician still has access.
  const protect = focused && !!view && !unitChanged && !leaving && (edited || stage !== 'idle');
  const allowExit = usePreventRemove(protect, ({ repeat }) => {
    if (camera) return setCamera(false);
    if (uploading.current) return stopPhotos();
    if (active.current) {
      toast(stage === 'opening' || stage === 'logging' ? jobText.savingSymptom : jobText.startingDiagnosis, 'info');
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
    if (conflict === 'voice' && query.isFetching) return <Loading label={jobText.checkingVisit} />;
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

  const scope = `${user.id}:${job.id}:${job.asset_id}`;
  function completedUpload(photo: CapturedPhoto) {
    const sent = sentPhotos.current.get(photo);
    if (sent?.scope !== scope) return;
    const age = Date.now() - sent.started;
    return age >= 0 && age < unclaimedMs ? sent.key : undefined;
  }

  async function start() {
    const trimmed = text.trim();
    const assetId = job.asset_id;
    if (!trimmed || !assetId || active.current || retryLabel || !online) return;
    Keyboard.dismiss();
    const controller = new AbortController();
    active.current = controller;
    setConfirmed(assetId);
    setError(null);
    let requested: string | undefined;
    try {
      const keys = new Map<CapturedPhoto, string>();
      for (const photo of photos) {
        const sent = completedUpload(photo);
        if (sent) {
          keys.set(photo, sent);
          continue;
        }
        const started = Date.now();
        uploading.current = controller;
        setPhotoNumber(keys.size + 1);
        setStage('photos');
        const key = await uploadNow(api, photo, controller.signal);
        if (controller.signal.aborted) return;
        sentPhotos.current.set(photo, { key, scope, started });
        keys.set(photo, key);
      }
      uploading.current = null;
      setStage('starting');
      const body = {
        job_id: job.id,
        expected_asset_id: assetId,
        symptom: trimmed,
        ...(audioKey ? { source: 'voice' as const, audio_key: audioKey } : { source: 'typed' as const }),
        ...(keys.size ? { photo_keys: [...keys.values()] } : {}),
      };
      // The first start and the job lookup can both lose their replies.
      // Only an unchanged issue may reuse that start's identifier.
      const fingerprint = JSON.stringify(body);
      requested = attempt?.fingerprint === fingerprint ? attempt.id : uuidv7();
      setAttempt({ id: requested, fingerprint, keys });
      const position = await startSession(api, { id: requested, ...body }, controller.signal);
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
      if (edited && session.id !== requested) {
        setResumed(session);
        return;
      }
      haptics.success();
      openSession(session.id);
    } catch (e) {
      if (controller.signal.aborted) return;
      // A definite rejection may concern the upload itself. An uncertain
      // outcome still needs the same keys for an exact retry.
      if (requested && e instanceof ApiError && !retryableRead(e)) {
        sentPhotos.current = new WeakMap();
        setAttempt(null);
      }
      if (requested && e instanceof ApiError && e.status === 409) {
        setConflict('start');
      } else if (e instanceof ApiError && e.status === 429) {
        // A refused request never reached the job. Keep the form open.
        if (e.retryAfterSeconds) delayRetry(e.retryAfterSeconds);
        setError(e.retryAfterSeconds ? errorText.rateLimitForm : describeError(e));
      } else if (requested && retryableRead(e)) {
        // The first check can already exist when only the response was lost.
        const fresh = await query.refetch();
        if (controller.signal.aborted) return;
        const visit = fresh.data;
        const session = visit?.session;
        if (fresh.isSuccess && !visit?._offline && visit?.asset_id === assetId && session?.job_id === job.id &&
          (session.status === 'active' || session.status === 'concluded')) {
          void queryClient.invalidateQueries({ queryKey: ['jobs'] });
          if (edited && session.id !== requested) setResumed(session);
          else openSession(session.id);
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

  async function addToLog(session: Session, note: string, pendingPhotos: CapturedPhoto[]) {
    if (active.current || session.job_id !== job.id || session.status !== 'active' || confirmed !== job.asset_id) return;
    const controller = new AbortController();
    active.current = controller;
    setStage('logging');
    setLogFailed(false);
    try {
      const result = await engine.submit(issueObservations(session.id, note, pendingPhotos, completedUpload), 'local');
      if (controller.signal.aborted) return;
      if (result.state === 'rejected') toast(result.message, 'warning', 'next');
      else toast(jobText.logSaved, 'success', 'next');
      openSession(session.id);
    } catch {
      if (!controller.signal.aborted) setLogFailed(true);
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setStage('idle');
      }
    }
  }

  const discardSheet = (
    <Sheet visible={!!exit} onClose={() => setExit(null)} title={jobText.discardIssue}
      footer={<>
        <Button label={current ? jobText.backToReview : commonText.keepEditing} size="large" block onPress={() => setExit(null)} />
        <Button label={commonText.discardChanges} variant="danger" block onPress={discard} />
      </>}>
      <Text>{hasMedia
        ? jobText.discardMedia
        : jobText.discardSymptom}</Text>
    </Sheet>
  );
  const asset = job.asset;
  if (current && confirmed && !voiceUnit && !camera && !leaving && (stage === 'idle' || stage === 'logging')) {
    if (sessionRestriction(job, current, user, rows)) {
      return (
        <>
          <Screen topInset={false}>
            <Banner tone="unverified" title={jobText.checkJob}>{jobText.changedVisit}</Banner>
            {!!text && <Text selectable>{text}</Text>}
            <Button label={commonText.viewJob} block disabled={stage === 'logging'}
              onPress={() => router.dismissTo({ pathname: '/job/[id]', params: { id } })} />
          </Screen>
          {discardSheet}
        </>
      );
    }
    return (
      <>
        <Stack.Screen options={{ title: asset?.site_name ?? commonText.openVisit }} />
        <IssueReview session={current} text={text.trim()} photos={photos} sent={attempt?.keys} audioKey={audioKey}
          voiceRefused={conflict === 'voice'} busy={stage === 'logging'} failed={logFailed} add={(note, pending) => void addToLog(current, note, pending)}
          open={() => openSession(current.id)} leave={() => setExit({ repeat: () => openSession(current.id) })} />
        {discardSheet}
      </>
    );
  }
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
            disabled={!online || stage !== 'idle' || camera} visitStarted={!!current} onReviewUnit={setVoiceUnit}
            onConflict={() => {
              // A 409 may mean this same unit has just started a visit.
              setConfirmed(job.asset_id ?? null);
              setConflict('voice');
              void query.refetch();
            }}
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
      {discardSheet}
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
