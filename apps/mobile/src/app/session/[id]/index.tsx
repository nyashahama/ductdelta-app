import { router, Stack, useLocalSearchParams, type Href } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useRef, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { describeError } from '@/api/errors';
import { uuidv7 } from '@/api/ids';
import type { FeedbackReason, Quantity, SkipReason, TechEventInput } from '@/api/schemas';
import { voiceSupported } from '@/config';
import { CameraModal } from '@/features/capture/CameraModal';
import { FramedCamera } from '@/features/capture/FramedCamera';
import type { CapturedPhoto } from '@/features/capture/photo';
import { DraftExitSheet } from '@/features/DraftExitSheet';
import { earlierRepairRoute, sessionDraftRoute, useRepairIndex } from '@/features/fix/repairIndex';
import { SavedFaultCodes } from '@/features/library/SavedFaultCodes';
import { HypothesesSheet, MenuSheet, ReasonSheet, TextSheet } from '@/features/session/AnswerSheets';
import { ConclusionCard } from '@/features/session/ConclusionCard';
import { answersCurrentCard, leadingHypothesis } from '@/features/session/model';
import { ProgressFeed } from '@/features/session/ProgressFeed';
import { ExpectedReading, ReadingInstrument } from '@/features/session/ReadingInstrument';
import { useReadingDraft } from '@/features/session/readingDraft';
import { adjustReading, checkReading, maxReadingDigits, parseReading, readingInputText, unitLabel } from '@/features/session/units';
import { EarlierReading, ReadingLookup } from '@/features/session/EarlierReading';
import { EnterReading, ReadingSheet } from '@/features/session/ReadingSheet';
import { responseText, StepHistory } from '@/features/session/StepHistory';
import { visitEvidence } from '@/features/session/visitEvidence';
import { VisitIssue, VisitNotes } from '@/features/session/VisitNotes';
import { VisitGallery } from '@/features/session/VisitPhoto';
import { CardNotices, Citations, SafetyNote, StepCardView } from '@/features/session/StepCardView';
import { TalkButton, type VoiceClip } from '@/features/session/TalkButton';
import { useReadingInput } from '@/features/session/useReadingInput';
import { useSessionLive } from '@/features/session/useSessionLive';
import { useSessionTools } from '@/features/session/useSessionTools';
import { useVisitScreen } from '@/features/session/useVisitScreen';
import { VisitConnection } from '@/features/sync/SyncBanner';
import { deleteUnusedCaptures } from '@/offline/captures';
import { useData, useSyncState } from '@/offline/DataProvider';
import { keepFile } from '@/offline/files';
import { useOnline } from '@/offline/network';
import { localRefPrefix, type AttachmentInput } from '@/offline/outbox';
import { Banner, Button, color, EmptyState, haptics, Icon, Loading, Meter, PressableScale, radius, space, Text, useToast, type IconName } from '@/ui';
import { chromeScale, type } from '@/ui/tokens';
import { useWorkTime } from '@/ui/useWorkTime';
import { useDismissOnBack } from '@/ui/useDismissOnBack';
import { abandonReasonLabels, equipmentName, feedbackReasonLabels, percent, skipReasonLabels, visitUnit } from '@/ui/format';

export default function SessionScreen() {
  const params = useLocalSearchParams<{ id: string; history?: string; reading?: string }>();
  return <SessionFlow key={params.id} {...params} />;
}

function SessionFlow({ id, history, reading }: { id: string; history?: string; reading?: string }) {
  const insets = useSafeAreaInsets();
  const { dateTime } = useWorkTime();
  const { width, fontScale } = useWindowDimensions();
  const compact = width < 375;
  // "Stop waiting" detaches the stream until the session moves on.
  const [detachedAt, setDetachedAt] = useState<number | null>(null);
  const { session: query, job, rows, blocked } = useVisitScreen(id, 'step');
  const cachedLastSeq = query.data?.events.reduce((max, e) => Math.max(max, e.seq), 0) ?? null;
  const detached = detachedAt !== null && detachedAt === cachedLastSeq;
  const live = useSessionLive(id, { detached: detached || !!blocked, rows, query });
  const { view } = live;
  const online = useOnline();
  const { engine, store } = useData();
  const sync = useSyncState();
  const toast = useToast();
  const [editing, setEditing] = useState<{ resultId: string; stepSeq: number; draft: string } | null>(null);
  const [correctionValue, setCorrectionValue] = useState<Quantity | null>(null);
  const [showHistory, setShowHistory] = useState(history === 'show');
  const repairs = useRepairIndex();
  const [sentFor, setSentFor] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [alternative, setAlternative] = useState(true);
  const [noteEntry, setNoteEntry] = useState(0);
  const [feedbackEntry, setFeedbackEntry] = useState(0);
  const [deciding, setDeciding] = useState(false);
  const submitting = useRef(false);

  // The job can be relinked after a diagnosis ends. Its current unit
  // and manual do not necessarily belong to this log.
  const ended = view?.status === 'abandoned';
  const equipment = ended ? query.data?.equipment_at_start : job.data?.asset;
  const unit = visitUnit(equipment);
  const unitName = equipmentName(equipment) || 'Diagnosis';
  const site = ended ? undefined : job.data?.asset?.site_name?.trim() || undefined;
  const card = view?.awaiting ?? null;
  const currentReading = card?.kind === 'test' ? card.seq : undefined;
  const draftQuery = useReadingDraft(id, currentReading);
  const savedDraft = draftQuery.data;
  const seq = Number(reading);
  const requested = Number.isSafeInteger(seq) && seq > 0 ? seq : undefined;
  const reviewSeq = requested !== currentReading ? requested : undefined;
  const review = useReadingDraft(id, reviewSeq);
  const waiting = !!(view?.pending || (sentFor !== null && card?.seq === sentFor));
  const showCard = view?.position === 'card' && card !== null && !waiting;
  const input = useReadingInput(card, draftQuery.save, showCard && !blocked);
  const draft = input.draft ?? savedDraft;
  const readingValue = draft ? parseReading(draft.text) : null;
  const quantity = draft && readingValue !== null ? { value: readingValue, unit: draft.unit } : null;
  const savedVisit = online && sync.phase !== 'offline' && !!(query.data?._offline || job.data?._offline || query.isError || job.isError);
  const checkingDraft = showCard && card.kind === 'test' && draftQuery.status !== 'success';
  const instrument = showCard && card.kind === 'test' && !!draft?.text;
  const correctable = view?.lastAnswer && view.position !== 'closed' ? view.steps.find((step) => step.card.seq === view.lastAnswer?.cardSeq) : undefined;
  const originalAnswer = correctable && (correctable.correctedBy ?? correctable.response);
  const resume = reading === 'resume' || requested !== undefined;
  const { sheet, setSheet, dismiss: dismissCorrection, camera, setCamera, resuming } = useSessionTools(
    card, resume, reviewSeq === undefined ? draft?.cardSeq : undefined,
  );
  const correcting = sheet === 'correct' || sheet === 'correctPad';
  const conflict = correcting && editing && (!correctable || view?.lastAnswer?.target.expected_result_id !== editing.resultId)
    ? editing : null;
  const refreshed = conflict && view?.steps.find((step) => step.card.seq === conflict.stepSeq);
  const editReading = originalAnswer?.kind === 'reading' && correcting && !conflict;
  const dark = !conflict && (instrument || editReading);
  const editedQuantity = editReading ? correctionValue ?? originalAnswer.quantity : null;

  const inCorrection = !!conflict || (editReading && sheet === 'correct');
  useDismissOnBack(inCorrection && !blocked, dismissCorrection);

  function openCorrection() {
    if (!correctable || !view?.lastAnswer) return;
    setEditing({ resultId: view.lastAnswer.target.expected_result_id, stepSeq: correctable.card.seq, draft: '' });
    setCorrectionValue(null);
    setSheet('correct');
  }
  const header = <Stack.Screen options={{ headerShown: false }} />;

  function leave() {
    if (router.canGoBack()) router.back();
    else if (live.jobId) router.replace({ pathname: '/job/[id]', params: { id: live.jobId } });
    else router.replace('/(tabs)');
  }

  // Allow two lines at every text size, including while syncing offline work.
  const connectionHeight = Math.max(48, 2 * type.footnote.lineHeight * Math.min(fontScale, chromeScale) + 10);
  const narrowTitle = compact || (width < 455 && fontScale > 1.25);
  const bar = (
    <View style={[styles.bar, { paddingTop: insets.top + 7 }, narrowTitle && styles.narrowBar, dark && styles.barDark]}>
      <View style={[styles.actionRow, narrowTitle && styles.tightRow]}>
        <RoundAction icon="chevron-down" label={inCorrection ? 'Back to check' : 'Back to visit'} onPress={inCorrection ? dismissCorrection : leave} dark={dark} />
        <View style={styles.barText}>
          <Text variant={narrowTitle ? 'smallStrong' : 'headline'} chrome accessibilityRole="header" tone={dark ? 'inverse' : 'primary'} numberOfLines={2}>{site ?? unitName}</Text>
        </View>
        <RoundAction icon="history" label="Visit log" onPress={() => setShowHistory(true)} dark={dark} testID="session-history" />
        <RoundAction icon="dots-horizontal" label="More actions" onPress={() => setSheet('menu')} dark={dark} testID="session-menu" />
      </View>
      <View style={[styles.visitRow, { minHeight: connectionHeight }]}>
        <Text variant="footnote" chrome style={[styles.flex, dark && styles.barDetail]} tone="secondary" numberOfLines={2}
          accessibilityLabel={unit.spoken ?? undefined}>
          {unit.caption || (ended ? 'Diagnosis ended' : 'Current visit')}
        </Text>
        <VisitConnection savedVisit={savedVisit} draft={checkingDraft || instrument || !!editReading || resuming} />
      </View>
    </View>
  );

  if (blocked || !view) return blocked ?? <Loading label="Loading diagnosis" />;

  const selected = resuming && requested !== undefined
    ? view.steps.find(step => step.card.seq === requested && step.card.kind === 'test') : undefined;
  const earlier = reviewSeq !== undefined ? review.data : null;
  const previous = selected && earlier && (!selected.response || Number.isSafeInteger(selected.response.seq)) ? selected : null;
  if (resuming && requested !== undefined && sheet !== 'reading' && !previous) {
    const lookup = reviewSeq !== undefined ? review : draftQuery;
    return <>
      {header}
      <ReadingLookup step={selected} status={lookup.status} retry={() => void lookup.refetch()} onClose={() => setSheet(null)} />
    </>;
  }
  const lead = leadingHypothesis(view.hypotheses);
  const lastStep = [...view.steps].reverse().find((s) => s.response);
  const lastAnswerText = lastStep ? responseText(lastStep.correctedBy ?? lastStep.response) : null;
  const ending = ended && showHistory ? query.data?.events.find(event => event.kind === 'abandoned') : undefined;
  const entries = showHistory ? visitEvidence([...(query.data?.events ?? []), ...live.queued], view) : [];

  function answer(event: TechEventInput, attachments: AttachmentInput[] = [], onSaved?: (online: boolean) => void) {
    if (submitting.current) {
      if (attachments.length) {
        void deleteUnusedCaptures(store, attachments.map(file => file.localUri));
      }
      toast(attachments.length ? 'Another change is saving. Try the capture again.' : 'Still saving the last change. Try again in a moment.', 'warning');
      return;
    }
    submitting.current = true;
    setSheet(null);
    setError(null);
    if (card && (answersCurrentCard(event, card) || event.kind === 'correction')) setSentFor(card.seq);
    haptics.press();
    void live.send(event, attachments).then((outcome) => {
      if (outcome.state === 'rejected') {
        setError(outcome.message);
        haptics.error();
      } else {
        onSaved?.(outcome.state === 'applied');
        if (outcome.state === 'applied' && event.kind === 'audio') void query.refetch();
      }
    }).catch((failure: unknown) => {
      void deleteUnusedCaptures(store, attachments.map(file => file.localUri));
      setError(describeError(failure));
      haptics.error();
    }).finally(() => {
      submitting.current = false;
      setSentFor(null);
    });
  }

  function recordReading(quantity: Quantity, confirmed: boolean) {
    if (!card) {
      return;
    }
    answer({ id: uuidv7(), kind: 'reading', payload: { v: 1, for_card_seq: card.seq, quantity, confirmed_out_of_range: confirmed } });
  }

  function choose(choice: string) {
    if (card) {
      answer({ id: uuidv7(), kind: 'answer', payload: { v: 1, for_card_seq: card.seq, choice } });
    }
  }

  function photo(captured: CapturedPhoto) {
    setCamera(null);
    if (card && camera === 'answer') {
      answer({ id: uuidv7(), kind: 'photo', payload: { v: 1, key: captured.localRef, for_card_seq: card.seq } }, [captured]);
    } else {
      answer({ id: uuidv7(), kind: 'photo', payload: { v: 1, key: captured.localRef } }, [captured],
        (sent) => toast(sent ? 'Photo added' : 'Photo saved on this phone'));
    }
  }

  async function voice(clip: VoiceClip) {
    const eventId = uuidv7();
    try {
      const kept = await keepFile(clip.uri, `${eventId}.m4a`);
      const attachment: AttachmentInput = { localRef: `${localRefPrefix}${eventId}`, kind: 'audio', contentType: 'audio/mp4', localUri: kept.uri, bytes: kept.bytes };
      const step = card && card.kind !== 'test' ? card.seq : undefined;
      const label = step ? 'Voice answer' : 'Voice note';
      answer(
        { id: eventId, kind: 'audio', payload: { v: 1, key: attachment.localRef, duration_ms: Math.round(clip.durationMs), for_card_seq: step } },
        [attachment],
        (sent) => toast(sent ? `${label} sent` : `${label} saved on this phone`),
      );
    } catch (e) {
      setError(describeError(e));
    }
  }

  function correct(quantity: Quantity | null, text: string | null, confirmed = false) {
    const last = view?.lastAnswer;
    if (!last || !correctable || last.target.expected_result_id !== editing?.resultId) {
      return;
    }
    const replacement = quantity
      ? { v: 1 as const, for_card_seq: last.cardSeq, quantity, confirmed_out_of_range: confirmed }
      : { v: 1 as const, for_card_seq: last.cardSeq, text: text ?? '' };
    answer(
      { id: uuidv7(), kind: 'correction', payload: { v: 1, ...last.target, replacement } },
      [],
      (sent) => toast(sent ? 'Correction sent. DuctDelta will rethink from there.' : 'Correction saved on this phone'),
    );
  }

  async function accept() {
    if (submitting.current || !view?.conclusion) return;
    if (view.accepted) {
      router.push({ pathname: '/session/[id]/close', params: { id } });
      return;
    }
    submitting.current = true;
    setDeciding(true);
    try {
      const outcome = await live.decide('accept', view.conclusion.cardSeq);
      if (!outcome) return;
      if (outcome.state === 'rejected') {
        setError(outcome.message);
        return;
      }
      haptics.success();
      router.push({ pathname: '/session/[id]/close', params: { id } });
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      submitting.current = false;
      setDeciding(false);
    }
  }

  async function reject(reason: string) {
    if (submitting.current || !view?.conclusion) return;
    submitting.current = true;
    setSheet(null);
    setDeciding(true);
    try {
      const outcome = await live.decide('reject', view.conclusion.cardSeq, reason);
      if (!outcome) return;
      if (outcome.state === 'rejected') setError(outcome.message);
      else toast(outcome.state === 'queued' ? 'Decision saved on this phone' : 'DuctDelta will keep diagnosing.');
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      submitting.current = false;
      setDeciding(false);
    }
  }

  async function abandon(reason: keyof typeof abandonReasonLabels, note: string) {
    if (submitting.current) return;
    submitting.current = true;
    setSheet(null);
    try {
      const outcome = await live.abandon(reason, note || undefined);
      if (!outcome) return;
      if (outcome.state === 'rejected') {
        setError(outcome.message);
        return;
      }
      if (outcome.state === 'applied') toast('Diagnosis ended', 'success', 'next');
      if (live.jobId) router.dismissTo({ pathname: '/job/[id]', params: { id: live.jobId } });
      else leave();
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      submitting.current = false;
    }
  }

  const active = view.status === 'active' || view.status === 'concluded';
  const repair = active && sessionDraftRoute(repairs, id);
  const manualDraft = repairs?.session[id] === 'manual';
  const asset = ended ? undefined : job.data?.asset;
  const jobId = live.jobId;
  const openManual = asset?.has_manuals && asset.equipment_model_id && jobId
    ? () => router.push({ pathname: '/manual/[id]', params: { id: asset.id, jobId } })
    : null;
  const menu = [
    ...(card && view.position === 'card' && !waiting
      ? [{ icon: 'flag-outline' as IconName, label: 'This step doesn’t look right', detail: 'Tell DuctDelta and get a different step', onPress: () => setSheet('feedback'), testID: 'menu-feedback' }]
      : []),
    ...(card && showCard && card.kind !== 'test' ? [{ icon: 'keyboard-outline' as IconName, label: 'Type an answer', onPress: () => setSheet('text'), testID: 'menu-type' }] : []),
    ...(correctable ? [{ icon: 'pencil-outline' as IconName, label: 'Correct my last answer', onPress: openCorrection }] : []),
    ...(active ? [{ icon: 'note-plus-outline' as IconName, label: 'Add a note', detail: 'Something DuctDelta should know', onPress: () => setSheet('note'), testID: 'menu-note' }] : []),
    ...(active ? [{ icon: 'camera-plus-outline' as IconName, label: 'Add a photo', onPress: () => setCamera('evidence') }] : []),
    ...(repair ? [{ icon: 'file-document-outline' as IconName, label: 'Resume repair draft', onPress: () => router.push(repair) }] : []),
    ...(active && jobId && repairs?.job[jobId] ? [{
      icon: 'file-document-outline' as IconName, label: 'Earlier repair draft',
      onPress: () => router.push(earlierRepairRoute(jobId, id)),
    }] : []),
    ...(active && !manualDraft ? [{ icon: 'clipboard-check-outline' as IconName, label: 'Close out with what I found', detail: 'Write the fix record now', onPress: () => router.push({ pathname: '/session/[id]/close', params: { id, manual: '1' } }) }] : []),
    ...(openManual ? [{
      icon: 'book-open-variant' as IconName, label: 'Service manual', testID: 'menu-manual',
      onPress: openManual,
    }] : []),
    ...(live.jobId ? [{ icon: 'briefcase-outline' as IconName, label: 'View job', onPress: () => router.push({ pathname: '/job/[id]', params: { id: live.jobId! } }) }] : []),
    ...(active ? [{ icon: 'close-octagon-outline' as IconName, label: 'End diagnosis', detail: 'Stop without a fix record', danger: true, onPress: () => setSheet('abandon'), testID: 'menu-abandon' }] : []),
  ];

  const choices = card?.choices ?? [];
  const tools = showCard ? (
    <View style={styles.tools}>
      <Tool icon="camera-outline" label="Photo" onPress={() => setCamera(card.kind === 'inspect' ? 'answer' : 'evidence')} testID="take-photo" />
      {voiceSupported ? <TalkButton key={card.seq} purpose={card.kind === 'test' ? 'note' : 'answer'} disabled={!!sheet || !!camera || showHistory} onRecorded={(clip) => void voice(clip)} label="Voice" /> : card.kind !== 'test' && <Tool icon="keyboard-outline" label="Type" onPress={() => setSheet('text')} testID="tool-type" />}
      <Tool icon="note-plus-outline" label="Note" onPress={() => setSheet('note')} testID="tool-note" />
      <Tool icon="debug-step-over" label="Skip" onPress={() => setSheet('skip')} testID="tool-skip" />
    </View>
  ) : null;
  const quantityCheck = draft ? checkReading(draft.text, draft.unit, card?.expected?.unit) : null;
  const directRecord = quantityCheck?.kind === 'ok' ? quantity : null;
  function nudgeCorrection(current: Quantity, delta: -1 | 1) {
    const adjusted = adjustReading(current, delta);
    if (adjusted === null || !editing) return;
    setCorrectionValue({ value: Number(adjusted), unit: current.unit });
    setEditing({ ...editing, draft: `${adjusted} ${unitLabel(current.unit)}` });
  }

  function adjust(delta: -1 | 1) {
    if (!quantity) {
      setSheet('reading');
      return;
    }
    const next = adjustReading(quantity, delta);
    if (next !== null) input.change(next, quantity.unit);
  }

  return (
    <>
      {header}
      <StatusBar style={dark ? 'light' : 'dark'} />
      <View style={[styles.root, dark && styles.dark]}>
        {bar}
        {conflict ? (
          <ScrollView contentContainerStyle={[styles.scroll, styles.content, { paddingBottom: insets.bottom + 16 }]} testID="correction-conflict">
            <Banner tone="unverified" title="This check changed">Your correction wasn’t sent. Review the latest check before editing again.</Banner>
            {refreshed ? <>
              <Text variant="headline">{refreshed.card.title}</Text>
              <Text variant="kicker" tone="secondary">Saved result</Text>
              <Text selectable>{responseText(refreshed.correctedBy ?? refreshed.response)}</Text>
            </> : null}
            {conflict.draft.trim() ? <>
              <Text variant="kicker" tone="secondary">Your unsent edit</Text>
              <Text selectable>{conflict.draft}</Text>
            </> : null}
            <Button label="Review latest check" size="large" block onPress={dismissCorrection} />
          </ScrollView>
        ) : editReading && correctable && editedQuantity ? (
          <ScrollView contentContainerStyle={styles.scroll}>
            <ReadingInstrument card={correctable.card} reading={editedQuantity} saved={false} previous={responseText(originalAnswer)} />
            <View style={[styles.content, compact && styles.compact, styles.answerPanel, { paddingBottom: insets.bottom + 16 }]}>
              <Text variant="bodyStrong">{`The original ${responseText(correctable.response)} stays in the log. Check the new value before saving.`}</Text>
              <Citations card={correctable.card} compact />
              <View style={styles.readingControls}>
                <RoundAction icon="minus" label="Decrease corrected reading" onPress={() => nudgeCorrection(editedQuantity, -1)} />
                <Button label="Enter value" icon="keyboard-outline" variant="secondary" style={[styles.flex, { paddingHorizontal: 8 }]} size="large" onPress={() => setSheet('correctPad')} testID="enter-correction" />
                <RoundAction icon="plus" label="Increase corrected reading" onPress={() => nudgeCorrection(editedQuantity, 1)} />
              </View>
              <Button label={`Save correction · ${readingInputText(editedQuantity.value)} ${unitLabel(editedQuantity.unit)}`} iconRight="arrow-right"
                size="large" block testID="save-correction"
                disabled={originalAnswer.quantity.value === editedQuantity.value && originalAnswer.quantity.unit === editedQuantity.unit}
                onPress={() => checkReading(readingInputText(editedQuantity.value), editedQuantity.unit, correctable.card.expected?.unit).kind === 'ok'
                  ? correct(editedQuantity, null)
                  : setSheet('correctPad')} />
              <Button label="Cancel" variant="quiet" size="large" block onPress={dismissCorrection} />
            </View>
          </ScrollView>
        ) : <ScrollView
          // A new step must start at its warnings, even after answering at the bottom.
          key={waiting ? 'pending' : view.card?.seq ?? view.position}
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => {
                setDetachedAt(null);
                void query.refetch();
                if (job.data?._offline || job.isError) void job.refetch();
              }}
              tintColor={instrument ? color.text.inverse : color.action.primary} colors={[color.action.primary]} />}
        >
          {instrument && card.safety.length > 0 ? <View style={styles.instrumentSafety}><SafetyNote card={card} /></View> : null}
          {instrument ? <ReadingInstrument card={card} reading={quantity} draft={draft} saved={!input.retry && !!savedDraft && savedDraft.text === draft?.text && savedDraft.unit === draft?.unit} /> : null}
          <View style={[styles.content, compact && styles.compact, instrument && styles.answerPanel, { paddingBottom: insets.bottom + 16 }]}>
            {error ? <Banner tone="danger" title="That answer was not accepted">{error}</Banner> : null}
            {input.retry && sheet !== 'reading' && <>
              <Banner tone="danger" title="Couldn’t save the reading draft">Check your phone’s storage. Keep this visit open until the reading is saved or recorded.</Banner>
              <Button label="Retry saving draft" icon="refresh" variant="secondary" block onPress={input.retry} />
            </>}

            {showCard && card ? (
              <>
                {instrument ? (
                  <>
                    <CardNotices card={card} includeSafety={false} />
                    <Text variant="bodyStrong">{card.instruction}</Text>
                    <Citations card={card} compact />
                    <View style={styles.readingControls}>
                      <RoundAction icon="minus" label="Decrease reading" onPress={() => adjust(-1)} testID="reading-minus" />
                      <Button label="Enter value" icon="keyboard-outline" variant="secondary" style={[styles.flex, { paddingHorizontal: 8 }]} size="large" onPress={() => setSheet('reading')} testID="enter-reading" />
                      <RoundAction icon="plus" label="Increase reading" onPress={() => adjust(1)} testID="reading-plus" />
                    </View>
                    {quantityCheck?.kind === 'invalid' && <Text tone="danger" accessibilityRole="alert">
                      {`Use up to ${maxReadingDigits} digits before recording.`}
                    </Text>}
                    {quantityCheck?.kind === 'incompatible' && card.expected && <Text variant="callout" tone="danger" accessibilityRole="alert">
                      {`Choose ${unitLabel(card.expected.unit)} or a compatible unit before recording.`}
                    </Text>}
                    {quantity ? <Button label={`${online ? 'Record' : 'Save on phone'} · ${readingInputText(quantity.value)} ${unitLabel(quantity.unit)}`} iconRight="arrow-right" size="large" block disabled={quantityCheck?.kind === 'incompatible'}
                      onPress={() => directRecord ? recordReading(directRecord, false) : setSheet('reading')} testID="record-instrument" /> : null}
                  </>
                ) : (
                  <>
                    <StepCardView card={card} expected={card.kind === 'test' ? <ExpectedReading card={card} /> : undefined} />
                    {card.kind !== 'test' && correctable ? (
                      <View style={styles.savedAnswer}>
                        <Icon name="check-all" tint={color.verified.text} size={20} />
                        <Text variant="subhead" style={[styles.flex, styles.bold]}>{`${responseText(correctable.correctedBy ?? correctable.response)} saved`}</Text>
                        <Button label="Correct" variant="quiet" iconRight="pencil-outline" onPress={openCorrection} testID="correct-last" />
                      </View>
                    ) : null}
                    {card.kind === 'test' ? <EnterReading status={draftQuery.status} open={() => setSheet('reading')}
                      retry={() => void draftQuery.refetch()} /> : null}
                    {choices.length > 0 && card.kind !== 'test' ? <Choices choices={choices} onChoose={choose} /> : null}
                    {card.kind !== 'test' && choices.length === 0 ? (
                      card.kind === 'inspect'
                        ? <Button label="Take photo" iconRight="camera-outline" size="large" block onPress={() => setCamera('answer')} testID="inspect-photo" />
                        : <Button label="Type answer" iconRight="keyboard-outline" size="large" block onPress={() => setSheet('text')} testID="type-answer" />
                    ) : null}
                  </>
                )}
              </>
            ) : null}

            {waiting && view.status === 'active' ? (
              <ProgressFeed
                progress={live.progress}
                stream={live.stream}
                waitingToSend={view.waitingToSend}
                retrying={sync.phase === 'backoff'}
                retryAllowedAt={sync.retryAllowedAt}
                online={online}
                lastAnswer={lastAnswerText}
                lastCard={lastStep?.card ?? view.card}
                onSync={() => { void engine.trigger('manual'); void query.refetch(); }}
                onViewQueue={() => router.push('/sync' as Href)}
                onResume={() => { setDetachedAt(null); void query.refetch(); }}
                detached={detached}
                onStopWaiting={() => setDetachedAt(cachedLastSeq)}
              />
            ) : null}

            {view.position === 'concluded' && view.conclusion ? (
              <>
                <ConclusionCard conclusion={view.conclusion} card={card ?? view.card} steps={view.steps} onEvidence={() => setShowHistory(true)} onAlternative={() => setSheet('reject')} />
                <View style={styles.conclusionActions}>
                  {repair && <Button label="Resume repair draft" size="large" block disabled={deciding} onPress={() => router.push(repair)} />}
                  {(!repair || manualDraft || !view.accepted) && (
                    <Button label={!view.accepted ? 'Accept & review' : manualDraft ? 'Use suggested cause' : 'Review repair'}
                      variant={repair ? 'secondary' : 'primary'} iconRight="arrow-right" size="large" block
                      loading={deciding} onPress={() => void accept()} testID="accept-conclusion" />
                  )}
                  {!manualDraft && <Button label="I found something else" variant="quiet" size="large" block disabled={deciding}
                    onPress={() => setSheet('differentFinding')} testID="other-finding" />}
                </View>
              </>
            ) : null}

            {view.position === 'unavailable' && !waiting ? (
              <View style={styles.stopped} testID="assistant-stopped">
                <Banner tone={view.lastError?.code === 'budget_exceeded' ? 'unverified' : 'danger'} title={view.lastError?.code === 'budget_exceeded' ? 'Assistant limit reached' : 'The assistant stopped'}>
                  {view.lastError?.code === 'budget_exceeded'
                    ? 'Your company’s assistant budget is used up for now. You can still close out with what you found.'
                    : view.lastError?.message || 'The assistant is unavailable right now. Your answers are saved.'}
                </Banner>
                {view.lastError?.code !== 'budget_exceeded' ? <Button label="Try again" icon="refresh" size="large" block onPress={() => answer({ id: uuidv7(), kind: 'resumed', payload: { v: 1 } })} testID="retry" /> : null}
                {openManual && asset ? (
                  <>
                    <Button label="Search this manual" icon="book-open-variant" variant="secondary" size="large" block onPress={openManual} />
                    <SavedFaultCodes key={asset.id} asset={asset} />
                  </>
                ) : null}
                <Button label="Close out with what I found" variant="ghost" size="large" block onPress={() => router.push({ pathname: '/session/[id]/close', params: { id, manual: '1' } })} />
              </View>
            ) : null}

            {view.position === 'closed' ? (
              <EmptyState
                icon={view.status === 'closed' ? 'check-decagram' : 'close-octagon-outline'}
                title={view.status === 'closed' ? 'Fix recorded' : 'Diagnosis ended'}
                message={view.status === 'closed' ? 'This job is closed out.' : 'This diagnosis was stopped without a fix record.'}
                actionLabel={job.data?.fix_record_id ? 'View fix record' : live.jobId ? 'View job' : undefined}
                onAction={() =>
                  job.data?.fix_record_id
                    ? router.push({ pathname: '/fix/[id]', params: { id: job.data.fix_record_id } })
                    : live.jobId && router.push({ pathname: '/job/[id]', params: { id: live.jobId } })
                }
              />
            ) : null}

            {view.symptom && view.steps.length === 0 && !showCard ? (
              <View style={styles.symptom}>
                <Text variant="kicker" tone="secondary">
                  Symptom
                </Text>
                <Text variant="body">{view.symptom}</Text>
              </View>
            ) : null}
            {lead && view.status === 'active' ? (
              <PressableScale onPress={() => setSheet('hypotheses')} accessibilityRole="button" accessibilityLabel={`Likely: ${lead.cause}, ${percent(lead.likelihood)}. Show all`} style={styles.lead} testID="hypothesis-pill">
                <Icon name="lightbulb-on-outline" size={20} tint={color.action.primary} />
                <View style={styles.flex}>
                  <Text variant="subhead">
                    <Text variant="subhead" tone="secondary">
                      Likely:{' '}
                    </Text>
                    <Text variant="subhead" style={styles.bold}>
                      {lead.cause}
                    </Text>
                  </Text>
                  <Meter value={lead.likelihood} label={`Likelihood of ${lead.cause}`} />
                </View>
                <Text variant="subhead" tone="action" style={styles.bold}>
                  {percent(lead.likelihood)}
                </Text>
              </PressableScale>
            ) : null}
            {tools}
          </View>
        </ScrollView>}
      </View>

      <DraftExitSheet name="reading" exit={input} />
      {previous && earlier && (
        <EarlierReading key={earlier.savedAt} step={previous} draft={earlier}
          onClose={() => setSheet(null)} discard={review.discard} />
      )}
      {card?.kind === 'test' && sheet === 'reading' ? (
        <ReadingSheet key={`reading-${card.seq}`} visible onClose={() => setSheet(null)} card={card} context={unitName}
          initialText={draft?.text} initialUnit={draft?.unit} retrySave={input.retry} onSubmit={recordReading}
          onChange={(text, unit) => {
            // Clearing the resumed value starts a fresh entry in the same editor.
            if (resuming) setSheet('reading');
            input.change(text, unit);
          }} />
      ) : null}
      {card && card.kind !== 'test' ? (
        <TextSheet
          key={`text-${card.seq}`}
          visible={sheet === 'text'}
          onClose={() => setSheet(null)}
          title="Your answer"
          subtitle={card.title}
          label="Answer"
          placeholder="What did you find?"
          maxLength={4000}
          confirmLabel="Send answer"
          onSubmit={(text) => answer({ id: uuidv7(), kind: 'answer', payload: { v: 1, for_card_seq: card.seq, text } })}
          testID="text-answer"
        />
      ) : null}
      {card ? (
        <ReasonSheet<SkipReason>
          key={`skip-${card.seq}`}
          visible={sheet === 'skip'}
          onClose={() => setSheet(null)}
          title="Skip this step?"
          subtitle="DuctDelta will suggest another way forward."
          reasons={skipReasonLabels}
          noteLabel="Anything to add"
          noteMax={1000}
          confirmLabel="Skip step"
          onSubmit={(reason, note) => answer({ id: uuidv7(), kind: 'skip', payload: note ? { v: 1, for_card_seq: card.seq, reason, note } : { v: 1, for_card_seq: card.seq, reason } })}
          testID="skip"
        />
      ) : null}
      {card ? (
        <ReasonSheet<FeedbackReason>
          key={`feedback-${card.seq}-${feedbackEntry}`}
          visible={sheet === 'feedback'}
          onClose={() => setSheet(null)}
          title="What’s wrong with this step?"
          subtitle="Your feedback helps DuctDelta get better."
          reasons={feedbackReasonLabels}
          noteLabel="Tell us more"
          noteMax={1000}
          confirmLabel={alternative ? 'Send and get another step' : 'Send feedback'}
          onSubmit={(reason, note) => {
            answer({
              id: uuidv7(),
              kind: 'feedback',
              payload: { v: 1, for_card_seq: card.seq, reason, ...(note ? { note } : {}), request_alternative: alternative },
            }, [], (sent) => {
              setFeedbackEntry(entry => entry + 1);
              setAlternative(true);
              toast(sent ? 'Feedback sent' : 'Feedback saved on this phone');
            });
          }}
          testID="feedback"
        >
          <PressableScale onPress={() => setAlternative((a) => !a)} accessibilityRole="switch" accessibilityLabel="Suggest a different step" aria-checked={alternative} style={styles.toggle}>
            <Icon name={alternative ? 'checkbox-marked' : 'checkbox-blank-outline'} size={26} tint={color.action.primary} />
            <Text variant="bodyStrong" style={styles.flex}>
              Suggest a different step
            </Text>
          </PressableScale>
        </ReasonSheet>
      ) : null}
      <TextSheet
        key={`note-${noteEntry}`}
        visible={sheet === 'note'}
        onClose={() => setSheet(null)}
        title="Add a note"
        subtitle="DuctDelta reads it before the next step."
        label="Note"
        placeholder="e.g. Customer says it started after a storm"
        maxLength={4000}
        confirmLabel="Add note"
        onSubmit={(text) => answer({ id: uuidv7(), kind: 'note', payload: { v: 1, text } }, [], (sent) => {
          setNoteEntry(entry => entry + 1);
          toast(sent ? 'Note added' : 'Note saved on this phone');
        })}
        testID="note"
      />
      <TextSheet
        visible={sheet === 'reject'}
        onClose={() => setSheet(null)}
        title="Why isn’t that it?"
        subtitle="DuctDelta will keep diagnosing with this in mind."
        label="Reason"
        placeholder="e.g. Already replaced the capacitor last week"
        maxLength={2000}
        confirmLabel="Keep diagnosing"
        onSubmit={(reason) => void reject(reason)}
        testID="reject"
      />
      <ReasonSheet
        visible={sheet === 'abandon'}
        onClose={() => setSheet(null)}
        title="End this diagnosis?"
        subtitle="The job stays open. You can close it out from the job screen."
        reasons={abandonReasonLabels}
        noteLabel="Anything to add"
        noteMax={2000}
        confirmLabel="End diagnosis"
        danger
        onSubmit={(reason, note) => void abandon(reason, note)}
        testID="abandon"
      />
      {correctable && originalAnswer?.kind === 'reading' && editedQuantity && sheet === 'correctPad' ? (
        <ReadingSheet
          key={`correct-${correctable.card.seq}`}
          visible
          onClose={() => {
            if (editing) setEditing({ ...editing, draft: correctionValue ? `${readingInputText(correctionValue.value)} ${unitLabel(correctionValue.unit)}` : '' });
            setSheet('correct');
          }}
          onChange={(text, unit) => {
            if (editing) setEditing({ ...editing, draft: text ? `${text} ${unitLabel(unit)}` : '' });
          }}
          card={correctable.card}
          initial={editedQuantity}
          previous={originalAnswer.quantity}
          title="Correct reading"
          context={unitName}
          onSubmit={(quantity, confirmed) => correct(quantity, null, confirmed)}
        />
      ) : correctable && !conflict && !editReading && sheet === 'correct' ? (
        <TextSheet
          key={`correct-${correctable.card.seq}`}
          visible={sheet === 'correct'}
          onClose={() => setSheet(null)}
          title="Correct your answer"
          subtitle={correctable.card.title}
          label="Corrected answer"
          initial={responseText(correctable.correctedBy ?? correctable.response)}
          maxLength={4000}
          onChange={(draft) => { if (editing) setEditing({ ...editing, draft }); }}
          confirmLabel="Send correction"
          onSubmit={(text) => correct(null, text)}
        />
      ) : null}
      <HypothesesSheet visible={sheet === 'hypotheses'} onClose={() => setSheet(null)} hypotheses={view.hypotheses} />
      <MenuSheet visible={sheet === 'menu'} onClose={() => setSheet(null)} title="Diagnosis" items={menu} />
      <VisitGallery sessionId={id} log={{
        visible: showHistory, subtitle: ending ? `Ended ${dateTime(ending.client_created_at ?? ending.created_at)}` : site ?? unitName,
        onClose: ended && history === 'show' ? leave : () => setShowHistory(false),
      }}>
        {savedVisit && <Banner tone="info">Showing the saved visit log.</Banner>}
        {ended && !equipment ? <Banner tone="info">Original equipment unavailable.</Banner>
          : ended && equipment && job.data?.asset_id && equipment.id !== job.data.asset_id ? (
            <Banner tone="info">The job now has a different unit. This log shows the original equipment.</Banner>
          ) : null}
        <StepHistory steps={view.steps} correctableSeq={correctable?.card.seq ?? null} onCorrect={() => { setShowHistory(false); openCorrection(); }} />
        {view.symptom ? (
          <VisitIssue text={view.symptom} equipment={equipmentName(equipment)} serial={equipment?.serial} />
        ) : null}
        <VisitNotes entries={entries} />
        {!lastStep && !entries.length ? <Text variant="body" tone="secondary">Your answers, notes and photos will appear here.</Text> : null}
      </VisitGallery>
      <MenuSheet visible={sheet === 'differentFinding'} onClose={() => setSheet(null)} title="I found something else" items={[
        { icon: 'clipboard-check-outline', label: 'Write what I found', onPress: () => router.push({ pathname: '/session/[id]/close', params: { id, manual: '1' } }) },
        { icon: 'comment-question-outline', label: 'Ask for another check', onPress: () => setSheet('reject') },
      ]} />
      <CameraModal visible={camera !== null} onClose={() => setCamera(null)}>
        {camera ? <FramedCamera
          title={camera === 'answer' ? 'Inspect' : 'Visit photo'}
          hint={camera === 'answer' && card ? card.title : 'Photograph what you see'}
          detail="Allow the camera to add an observation to this visit."
          aspect={1.42}
          onCaptured={photo}
          onManual={() => { setCamera(null); setSheet(camera === 'answer' ? 'text' : 'note'); }}
          manualLabel={camera === 'answer' ? 'Type' : 'Write note'}
          onClose={() => setCamera(null)}
        /> : null}
      </CameraModal>
    </>
  );
}

function Tool({ icon, label, onPress, testID }: { icon: IconName; label: string; onPress: () => void; testID?: string }) {
  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={styles.tool} testID={testID}>
      <Icon name={icon} size={24} tint={color.text.primary} />
      <Text variant="footnote" chrome>
        {label}
      </Text>
    </PressableScale>
  );
}

function Choices({ choices, onChoose }: { choices: string[]; onChoose: (choice: string) => void }) {
  const [first, ...other] = choices;
  return (
    <View style={styles.choiceList}>
      <Button label={first!} iconRight="arrow-right" size="large" block onPress={() => onChoose(first!)} testID={`choice-${first}`} />
      <View style={other.length === 2 ? styles.choiceRow : styles.choiceList}>
        {other.map((choice, index) => (
          <Button key={choice} label={choice} variant={index === 0 ? 'secondary' : 'ghost'} size="large"
            style={other.length === 2 ? styles.flex : undefined} onPress={() => onChoose(choice)} testID={`choice-${choice}`} />
        ))}
      </View>
    </View>
  );
}

function RoundAction({ icon, label, onPress, dark, testID }: { icon: IconName; label: string; onPress: () => void; dark?: boolean; testID?: string }) {
  return (
    <PressableScale accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={[styles.round, dark && styles.roundDark]} testID={testID}>
      <Icon name={icon} size={22} tint={dark ? color.text.inverse : color.text.primary} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas },
  dark: { backgroundColor: color.offline.bg },
  bar: { width: '100%', maxWidth: 600, alignSelf: 'center', paddingHorizontal: 16, backgroundColor: color.bg.canvas },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  narrowBar: { paddingHorizontal: 12 },
  tightRow: { gap: 5 },
  visitRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, gap: 6 },
  barDark: { backgroundColor: color.offline.bg },
  barText: { flex: 1, minHeight: 48, justifyContent: 'center', gap: 2 },
  barDetail: { color: '#C6D0E2' },
  round: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: color.bg.surface },
  roundDark: { backgroundColor: '#343E50' },
  scroll: { flexGrow: 1, width: '100%', maxWidth: 600, alignSelf: 'center' },
  compact: { paddingHorizontal: 16 },
  content: { flexGrow: 1, paddingHorizontal: 24, paddingTop: 4, gap: 12 },
  instrumentSafety: { paddingHorizontal: 24, paddingBottom: 12 },
  answerPanel: { backgroundColor: color.bg.canvas, borderTopLeftRadius: 29, borderTopRightRadius: 29, paddingTop: 16 },
  flex: { flex: 1 },
  bold: { fontFamily: 'Geist-600' },
  lead: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: color.bg.surface, borderRadius: radius.button, paddingHorizontal: space.lg, paddingVertical: space.md },
  choiceList: { gap: 10 },
  choiceRow: { flexDirection: 'row', gap: 10 },
  readingControls: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  savedAnswer: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, borderRadius: 15, backgroundColor: color.bg.surface, minHeight: 58 },
  conclusionActions: { marginTop: 'auto', gap: 4, paddingTop: 16 },
  tools: { marginTop: 'auto', flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 2, width: '100%', minHeight: 58 },
  tool: { flex: 1, minWidth: 45, minHeight: 55, alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: space.xs },
  stopped: { gap: space.md },
  symptom: { gap: space.xs },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56 },
});
