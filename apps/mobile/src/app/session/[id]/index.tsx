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
import { statusLine, useVisitHelp } from '@/features/help/useVisitHelp';
import { SavedFaultCodes } from '@/features/library/SavedFaultCodes';
import { HypothesesSheet, MenuSheet, ReasonSheet, TextSheet } from '@/features/session/AnswerSheets';
import { ConclusionCard } from '@/features/session/ConclusionCard';
import { answersCurrentCard, leadingHypothesis } from '@/features/session/model';
import { ProgressFeed } from '@/features/session/ProgressFeed';
import { ExpectedReading, ReadingInstrument } from '@/features/session/ReadingInstrument';
import { useReadingDraft } from '@/features/session/readingDraft';
import { checkReading, maxReadingDigits, parseReading, readingInputText, unitLabel } from '@/features/session/units';
import { EarlierAnswer } from '@/features/session/EarlierAnswer';
import { EarlierReading, ReadingLookup } from '@/features/session/EarlierReading';
import { EnterReading, ReadingSheet } from '@/features/session/ReadingSheet';
import { PreviousAnswer, StepAnswers } from '@/features/session/StepAnswers';
import { responseText } from '@/features/session/StepHistory';
import { visitEvidence } from '@/features/session/visitEvidence';
import { VisitLogContents } from '@/features/session/VisitLogContents';
import { VisitGallery } from '@/features/session/VisitPhoto';
import { CardNotices, Citations, SafetyNote, StepCardView } from '@/features/session/StepCardView';
import { TalkButton, type VoiceClip } from '@/features/session/TalkButton';
import { useReadingDial } from '@/features/session/useReadingDial';
import { useReadingInput } from '@/features/session/useReadingInput';
import { useSessionLive } from '@/features/session/useSessionLive';
import { useSessionTools } from '@/features/session/useSessionTools';
import { useVisitScreen } from '@/features/session/useVisitScreen';
import { VisitConnection } from '@/features/sync/SyncBanner';
import { commonText, draftText, mutationText, readingText, repairText, statusText, visitText } from '@/messages';
import { deleteUnusedCaptures } from '@/offline/captures';
import { useData, useSyncState } from '@/offline/DataProvider';
import { keepFile } from '@/offline/files';
import { useOnline } from '@/offline/network';
import { localRefPrefix, type AttachmentInput } from '@/offline/outbox';
import { Banner, Button, color, EmptyState, haptics, Icon, Loading, PressableScale, radius, space, Text, useToast, type IconName } from '@/ui';
import { chromeScale, type } from '@/ui/tokens';
import { useWorkTime } from '@/ui/useWorkTime';
import { usePullRefresh } from '@/ui/usePullRefresh';
import { useDismissOnBack } from '@/ui/useDismissOnBack';
import { abandonReasonLabels, equipmentName, feedbackReasonLabels, skipReasonLabels, visitUnit } from '@/ui/format';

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
  const pull = usePullRefresh(() => {
    setDetachedAt(null);
    return Promise.all([query.refetch(), job.data?._offline || job.isError ? job.refetch() : undefined]);
  });
  const cachedLastSeq = query.data?.events.reduce((max, e) => Math.max(max, e.seq), 0) ?? null;
  const detached = detachedAt !== null && detachedAt === cachedLastSeq;
  const live = useSessionLive(id, { detached: detached || !!blocked, rows, query });
  const help = useVisitHelp(id, !blocked && query.data?.id === id);
  const { view } = live;
  const online = useOnline();
  const { engine, store } = useData();
  const sync = useSyncState();
  const toast = useToast();
  const [editing, setEditing] = useState<{ resultId: string; stepSeq: number; draft: string } | null>(null);
  const [correctionValue, setCorrectionValue] = useState<Quantity | null>(null);
  const [showHistory, setShowHistory] = useState(history === 'show');
  const repairs = useRepairIndex();
  const [sentFor, setSentFor] = useState<{ seq: number; kind: TechEventInput['kind'] } | null>(null);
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
  const unitName = equipmentName(equipment) || commonText.diagnosis;
  const site = ended ? undefined : job.data?.asset?.site_name?.trim() || undefined;
  const card = view?.awaiting ?? null;
  const currentReading = card?.kind === 'test' ? card.seq : undefined;
  const draftQuery = useReadingDraft(id, currentReading);
  const savedDraft = draftQuery.data;
  const seq = Number(reading);
  const requested = Number.isSafeInteger(seq) && seq > 0 ? seq : undefined;
  const reviewSeq = requested !== currentReading ? requested : undefined;
  const review = useReadingDraft(id, reviewSeq);
  const sending = sentFor && card?.seq === sentFor.seq ? sentFor.kind : null;
  const waiting = !!(view?.pending || sending);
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
  const { sheet, setSheet, dismiss: dismissCorrection, camera, setCamera, resuming, changeAnswer, earlierAnswer } = useSessionTools(
    card, resume, reviewSeq === undefined ? draft?.cardSeq : undefined,
  );
  const correcting = sheet === 'correct' || sheet === 'correctPad';
  const conflict = correcting && editing && (!correctable || view?.lastAnswer?.target.expected_result_id !== editing.resultId)
    ? editing : null;
  const refreshed = conflict && view?.steps.find((step) => step.card.seq === conflict.stepSeq);
  const editReading = originalAnswer?.kind === 'reading' && correcting && !conflict;
  const reviewingEdit = correcting || sheet === 'text' || !!earlierAnswer;
  const dark = !conflict && (instrument || editReading);
  const editedQuantity = editReading ? correctionValue ?? originalAnswer.quantity : null;

  const dial = useReadingDial(quantity, input.change);
  const correctionDial = useReadingDial(editedQuantity, (text, unit) => {
    if (!editing) return;
    setCorrectionValue({ value: Number(text), unit });
    setEditing({ ...editing, draft: `${text} ${unitLabel(unit)}` });
  });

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
        <RoundAction icon="chevron-down" label={inCorrection ? visitText.backToCheck : commonText.backToVisit} onPress={inCorrection ? dismissCorrection : leave} dark={dark} />
        <View style={styles.barText}>
          <Text variant={narrowTitle ? 'smallStrong' : 'headline'} chrome accessibilityRole="header" tone={dark ? 'inverse' : 'primary'} numberOfLines={2}>{site ?? unitName}</Text>
        </View>
        <RoundAction icon="history" label={commonText.visitLog} onPress={() => setShowHistory(true)} dark={dark} testID="session-history" />
        {!correcting && <RoundAction icon="dots-horizontal" label={commonText.moreActions} onPress={() => setSheet('menu')} dark={dark} testID="session-menu" />}
      </View>
      <View style={[styles.visitRow, { minHeight: connectionHeight }]}>
        <Text variant="footnote" chrome style={[styles.flex, dark && styles.barDetail]} tone="secondary" numberOfLines={2}
          accessibilityLabel={unit.spoken ?? undefined}>
          {unit.caption || (ended ? statusText.ended : visitText.current)}
        </Text>
        <VisitConnection savedVisit={savedVisit} draft={checkingDraft || instrument || reviewingEdit || resuming} />
      </View>
    </View>
  );

  if (blocked || !view) return blocked ?? <Loading label={visitText.loading} />;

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
      toast(attachments.length ? visitText.captureBusy : visitText.saving, 'warning');
      return;
    }
    submitting.current = true;
    setSheet(null);
    setError(null);
    if (card && (answersCurrentCard(event, card) || event.kind === 'correction')) setSentFor({ seq: card.seq, kind: event.kind });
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
    if (card && !card.escalation) {
      answer({ id: uuidv7(), kind: 'answer', payload: { v: 1, for_card_seq: card.seq, choice } });
    }
  }

  function photo(captured: CapturedPhoto) {
    setCamera(null);
    if (card && camera === 'answer') {
      answer({ id: uuidv7(), kind: 'photo', payload: { v: 1, key: captured.localRef, for_card_seq: card.seq } }, [captured]);
    } else {
      answer({ id: uuidv7(), kind: 'photo', payload: { v: 1, key: captured.localRef } }, [captured],
        (sent) => toast(sent ? visitText.photoAdded : visitText.photoSaved));
    }
  }

  async function voice(clip: VoiceClip) {
    const eventId = uuidv7();
    try {
      const kept = await keepFile(clip.uri, `${eventId}.m4a`);
      const attachment: AttachmentInput = { localRef: `${localRefPrefix}${eventId}`, kind: 'audio', contentType: 'audio/mp4', localUri: kept.uri, bytes: kept.bytes };
      const step = card && card.kind !== 'test' ? card.seq : undefined;
      const label = step ? mutationText.voiceAnswer : commonText.voiceNote;
      answer(
        { id: eventId, kind: 'audio', payload: { v: 1, key: attachment.localRef, duration_ms: Math.round(clip.durationMs), for_card_seq: step } },
        [attachment],
        (sent) => toast(sent ? visitText.voiceSent(label) : visitText.voiceSaved(label)),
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
      (sent) => toast(sent ? visitText.correctionSent : visitText.correctionSaved),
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
      else toast(outcome.state === 'queued' ? visitText.decisionSaved : visitText.diagnosing);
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
      if (outcome.state === 'applied') toast(statusText.ended, 'success', 'next');
      if (live.jobId) router.dismissTo({ pathname: '/job/[id]', params: { id: live.jobId } });
      else leave();
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      submitting.current = false;
    }
  }

  const active = view.status === 'active' || view.status === 'concluded';
  const request = online && !help.isError ? help.data?.requests[0] : undefined;
  const helpLabel = request && request.status !== 'cancelled' ? statusLine(request) : active && online ? 'Ask a lead' : 'Lead requests';
  const showHelp = () => router.push({ pathname: '/session/[id]/help', params: { id } });
  const leadAction = <Button label={helpLabel} block icon="message-text-outline" onPress={showHelp} testID="ask-lead" />;
  const allowAlternative = showCard && card && (!card.escalation || card.unverified_claims) && card.step_number < 40;
  const canFlag = card && !card.technician_stopped && active && !waiting;
  const repair = active && sessionDraftRoute(repairs, id);
  const hasDraftToRemove = !!(repair || savedDraft);
  const manualDraft = repairs?.session[id] === 'manual';
  const asset = ended ? undefined : job.data?.asset;
  const jobId = live.jobId;
  const planFollowUp = active && jobId && job.data?.assigned_to
    ? () => router.push({ pathname: '/job/[id]/follow-up', params: { id: jobId } }) : null;
  const openManual = asset?.has_manuals && asset.equipment_model_id && jobId
    ? () => router.push({ pathname: '/manual/[id]', params: { id: asset.id, jobId } })
    : null;
  const menu = [
    { icon: 'message-text-outline' as IconName, label: helpLabel, onPress: showHelp, testID: 'menu-help' },
    ...(canFlag
      ? [{ icon: 'flag-outline' as IconName, label: view.conclusion ? visitText.flagCause : visitText.wrongStep, detail: allowAlternative ? visitText.getDifferentStep : undefined, onPress: () => setSheet('feedback'), testID: 'menu-feedback' }]
      : []),
    ...(card && showCard && !card.escalation && card.kind !== 'test' ? [{ icon: 'keyboard-outline' as IconName, label: visitText.typeAnswerLong, onPress: () => setSheet('text'), testID: 'menu-type' }] : []),
    ...(correctable ? [{ icon: 'pencil-outline' as IconName, label: visitText.correctLastAnswer, onPress: openCorrection }] : []),
    ...(active ? [{ icon: 'note-plus-outline' as IconName, label: visitText.addNoteLong, detail: card?.technician_stopped ? undefined : visitText.noteHint, onPress: () => setSheet('note'), testID: 'menu-note' }] : []),
    ...(active ? [{ icon: 'camera-plus-outline' as IconName, label: visitText.addPhoto, onPress: () => setCamera('evidence') }] : []),
    ...(repair ? [{ icon: 'file-document-outline' as IconName, label: commonText.resumeRepair, onPress: () => router.push(repair) }] : []),
    ...(active && jobId && repairs?.job[jobId] ? [{
      icon: 'file-document-outline' as IconName, label: draftText.earlierRepair,
      onPress: () => router.push(earlierRepairRoute(jobId, id)),
    }] : []),
    ...(active && !manualDraft ? [{ icon: 'clipboard-check-outline' as IconName, label: visitText.manualReport, detail: visitText.selfReport, onPress: () => router.push({ pathname: '/session/[id]/close', params: { id, manual: '1' } }) }] : []),
    ...(planFollowUp ? [{ icon: 'clock-outline' as IconName, label: 'Visit follow-up', detail: 'Record the next action and keep the job open',
      onPress: planFollowUp, testID: 'menu-follow-up' }] : []),
    ...(openManual ? [{
      icon: 'book-open-variant' as IconName, label: commonText.serviceManual, testID: 'menu-manual',
      onPress: openManual,
    }] : []),
    ...(live.jobId ? [{ icon: 'briefcase-outline' as IconName, label: commonText.viewJob, onPress: () => router.push({ pathname: '/job/[id]', params: { id: live.jobId! } }) }] : []),
    ...(active ? [{ icon: 'close-octagon-outline' as IconName, label: commonText.endDiagnosis, detail: visitText.stopWithoutReport, danger: true, onPress: () => setSheet('abandon'), testID: 'menu-abandon' }] : []),
  ];

  const tools = showCard && !card.escalation ? (
    <View style={styles.tools}>
      <Tool icon="camera-outline" label={commonText.photo} onPress={() => setCamera(card.kind === 'inspect' ? 'answer' : 'evidence')} testID="take-photo" />
      {voiceSupported ? <TalkButton key={card.seq} purpose={card.kind === 'test' ? 'note' : 'answer'} disabled={!!sheet || !!camera || showHistory} onRecorded={(clip) => void voice(clip)} label={commonText.voice} /> : card.kind !== 'test' && <Tool icon="keyboard-outline" label={commonText.type} onPress={() => setSheet('text')} testID="tool-type" />}
      <Tool icon="note-plus-outline" label={commonText.note} onPress={() => setSheet('note')} testID="tool-note" />
      <Tool icon="debug-step-over" label={commonText.skip} onPress={() => setSheet('skip')} testID="tool-skip" />
    </View>
  ) : null;
  const quantityCheck = draft ? checkReading(draft.text, draft.unit, card?.expected?.unit) : null;
  function adjust(delta: -1 | 1) {
    if (!quantity) setSheet('reading');
    else dial.adjust(delta);
  }

  return (
    <>
      {header}
      <StatusBar style={dark ? 'light' : 'dark'} />
      <View style={[styles.root, dark && styles.dark]}>
        {bar}
        {conflict ? (
          <ScrollView contentContainerStyle={[styles.scroll, styles.content, { paddingBottom: insets.bottom + 16 }]} testID="correction-conflict">
            <Banner tone="unverified" title={visitText.changedCheck}>{visitText.correctionFailed}</Banner>
            {refreshed ? <>
              <Text variant="headline">{refreshed.card.title}</Text>
              <Text variant="kicker" tone="secondary">{visitText.savedResult}</Text>
              <Text selectable>{responseText(refreshed.correctedBy ?? refreshed.response)}</Text>
            </> : null}
            {conflict.draft.trim() ? <>
              <Text variant="kicker" tone="secondary">{visitText.unsentCorrection}</Text>
              <Text selectable>{conflict.draft}</Text>
            </> : null}
            <Button label={visitText.reviewLatest} size="large" block onPress={dismissCorrection} />
          </ScrollView>
        ) : editReading && correctable && editedQuantity ? (
          <ScrollView contentContainerStyle={styles.scroll}>
            <ReadingInstrument card={correctable.card} reading={editedQuantity} saved={false} previous={responseText(originalAnswer)} />
            <View style={[styles.content, compact && styles.compact, styles.answerPanel, { paddingBottom: insets.bottom + 16 }]}>
              <Text variant="bodyStrong">{visitText.originalStays(responseText(correctable.response))}</Text>
              <Citations card={correctable.card} compact />
              <View style={styles.readingControls}>
                <RoundAction icon="minus" label={readingText.decreaseCorrection} onPress={() => correctionDial.adjust(-1)} />
                <Button label={readingText.enterValue} icon="keyboard-outline" variant="secondary" style={[styles.flex, { paddingHorizontal: 8 }]} size="large" onPress={() => setSheet('correctPad')} testID="enter-correction" />
                <RoundAction icon="plus" label={readingText.increaseCorrection} onPress={() => correctionDial.adjust(1)} />
              </View>
              <Button label={readingText.saveCorrection(readingInputText(editedQuantity.value), unitLabel(editedQuantity.unit))} iconRight="arrow-right"
                size="large" block testID="save-correction"
                disabled={originalAnswer.quantity.value === editedQuantity.value && originalAnswer.quantity.unit === editedQuantity.unit}
                onPress={() => correctionDial.submit(replacement => {
                  if (checkReading(readingInputText(replacement.value), replacement.unit, correctable.card.expected?.unit).kind === 'ok') correct(replacement, null);
                  else setSheet('correctPad');
                })} />
              <Button label={commonText.cancel} variant="quiet" size="large" block onPress={dismissCorrection} />
            </View>
          </ScrollView>
        ) : <ScrollView
          // A new step must start at its warnings, even after answering at the bottom.
          key={waiting ? 'pending' : view.card?.seq ?? view.position}
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl {...pull} tintColor={instrument ? color.text.inverse : color.action.primary} colors={[color.action.primary]} />}
        >
          {instrument && card.safety.length > 0 ? <View style={styles.instrumentSafety}><SafetyNote card={card} /></View> : null}
          {instrument ? <ReadingInstrument card={card} reading={quantity} draft={draft} saved={!input.retry && !!savedDraft && savedDraft.text === draft?.text && savedDraft.unit === draft?.unit} /> : null}
          <View style={[styles.content, compact && styles.compact, instrument && styles.answerPanel, { paddingBottom: insets.bottom + 16 }]}>
            {error ? <Banner tone="danger" title={visitText.answerRefused}>{error}</Banner> : null}
            {input.retry && sheet !== 'reading' && <>
              <Banner tone="danger" title={readingText.draftFailed}>{readingText.draftFailedHint}</Banner>
              <Button label={draftText.retrySaving} icon="refresh" variant="secondary" block onPress={input.retry} />
            </>}

            {showCard && card ? (
              <>
                {instrument ? (
                  <>
                    <CardNotices card={card} includeSafety={false} />
                    <Text variant="bodyStrong">{card.instruction}</Text>
                    <Citations card={card} compact />
                    <View style={styles.readingControls}>
                      <RoundAction icon="minus" label={readingText.decrease} onPress={() => adjust(-1)} testID="reading-minus" />
                      <Button label={readingText.enterValue} icon="keyboard-outline" variant="secondary" style={[styles.flex, { paddingHorizontal: 8 }]} size="large" onPress={() => setSheet('reading')} testID="enter-reading" />
                      <RoundAction icon="plus" label={readingText.increase} onPress={() => adjust(1)} testID="reading-plus" />
                    </View>
                    {quantityCheck?.kind === 'invalid' && <Text tone="danger" accessibilityRole="alert">
                      {readingText.maxDigits(maxReadingDigits)}
                    </Text>}
                    {quantityCheck?.kind === 'incompatible' && card.expected && <Text variant="callout" tone="danger" accessibilityRole="alert">
                      {readingText.chooseUnit(unitLabel(card.expected.unit))}
                    </Text>}
                    {quantity ? <Button label={readingText.record(online, readingInputText(quantity.value), unitLabel(quantity.unit))} iconRight="arrow-right" size="large" block disabled={quantityCheck?.kind === 'incompatible'}
                      onPress={() => dial.submit(value => quantityCheck?.kind === 'ok' ? recordReading(value, false) : setSheet('reading'))} testID="record-instrument" /> : null}
                  </>
                ) : (
                  <>
                    <StepCardView card={card} expected={card.kind === 'test' ? <ExpectedReading card={card} /> : undefined} />
                    {card.escalation ? (
                      <>
                        <PreviousAnswer previous={originalAnswer} onCorrect={openCorrection} />
                        {leadAction}
                        {card.technician_stopped && planFollowUp && (
                          <Button label={repairText.planFollowUp} icon="clock-outline" variant="secondary" block onPress={planFollowUp} />
                        )}
                        <Button label={visitText.manualReport} icon="clipboard-check-outline" variant="secondary" block
                          onPress={() => router.push({ pathname: '/session/[id]/close', params: { id, manual: '1' } })} />
                        {allowAlternative && <Button label={visitText.anotherCheck} variant="ghost" block
                          onPress={() => answer({ id: uuidv7(), kind: 'feedback', payload: { v: 1, for_card_seq: card.seq, reason: 'other', request_alternative: true } })} />}
                      </>
                    ) : card.kind === 'test' ? (
                      <EnterReading status={draftQuery.status} open={() => setSheet('reading')} retry={() => void draftQuery.refetch()} />
                    ) : (
                      <StepAnswers card={card} previous={originalAnswer} awaitingTranscript={view.awaitingTranscript}
                        onCorrect={openCorrection} onType={() => setSheet('text')} onPhoto={() => setCamera('answer')} onChoose={choose} />
                    )}
                  </>
                )}
              </>
            ) : null}

            {waiting && view.status === 'active' ? (
              <ProgressFeed
                progress={live.progress}
                stream={live.stream}
                waitingToSend={view.waitingToSend}
                sendingVoice={sending === 'audio'}
                retrying={sync.phase === 'backoff'}
                retryAllowedAt={sync.retryAllowedAt}
                online={online}
                lastAnswer={lastAnswerText}
                lastCard={sending === 'audio' ? card : lastStep?.card ?? view.card}
                onSync={() => { void engine.trigger('manual'); void query.refetch(); }}
                onVisitLog={() => setShowHistory(true)}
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
                  {repair && <Button label={commonText.resumeRepair} size="large" block disabled={deciding} onPress={() => router.push(repair)} />}
                  {(!repair || manualDraft || !view.accepted) && (
                    <Button label={!view.accepted ? visitText.acceptReview : manualDraft ? visitText.useSuggested : commonText.reviewRepair}
                      variant={repair ? 'secondary' : 'primary'} iconRight="arrow-right" size="large" block
                      loading={deciding} onPress={() => void accept()} testID="accept-conclusion" />
                  )}
                  {!manualDraft && <Button label={visitText.disagree} variant="quiet" size="large" block disabled={deciding}
                    onPress={() => setSheet('differentFinding')} testID="other-finding" />}
                  {canFlag && <Button label={visitText.flagCause} variant="quiet" icon="shield-alert-outline" block disabled={deciding}
                    onPress={() => setSheet('feedback')} testID="flag-suggestion" />}
                </View>
              </>
            ) : null}

            {view.position === 'unavailable' && !waiting ? (
              <View style={styles.stopped} testID="assistant-stopped">
                <Banner tone={view.lastError?.code === 'budget_exceeded' ? 'unverified' : 'danger'} title={view.lastError?.code === 'budget_exceeded' ? visitText.assistantLimit : visitText.assistantStopped}>
                  {view.lastError?.code === 'budget_exceeded'
                    ? visitText.assistantBudget
                    : view.lastError?.message || visitText.assistantUnavailable}
                </Banner>
                {view.lastError?.code !== 'budget_exceeded' ? <Button label={commonText.tryAgain} icon="refresh" size="large" block onPress={() => answer({ id: uuidv7(), kind: 'resumed', payload: { v: 1 } })} testID="retry" /> : null}
                {leadAction}
                {openManual && asset ? (
                  <>
                    <Button label={visitText.searchManual} icon="book-open-variant" variant="secondary" size="large" block onPress={openManual} />
                    <SavedFaultCodes key={asset.id} asset={asset} />
                  </>
                ) : null}
                <Button label={visitText.manualReport} variant="ghost" size="large" block onPress={() => router.push({ pathname: '/session/[id]/close', params: { id, manual: '1' } })} />
              </View>
            ) : null}

            {view.position === 'closed' ? (
              <EmptyState
                icon={view.status === 'closed' ? 'check-decagram' : 'close-octagon-outline'}
                title={view.status === 'closed' ? statusText.closedDiagnosis : statusText.ended}
                message={view.status === 'closed' ? visitText.closed : visitText.stopped}
                actionLabel={job.data?.fix_record_id ? commonText.viewFix : live.jobId ? commonText.viewJob : undefined}
                onAction={() =>
                  job.data?.fix_record_id
                    ? router.push({ pathname: '/fix/[id]', params: { id: job.data.fix_record_id } })
                    : live.jobId && router.push({ pathname: '/job/[id]', params: { id: live.jobId } })
                }
              />
            ) : null}

            {request && request.status !== 'cancelled' && !waiting && !card?.escalation && view.position !== 'unavailable' ?
              <Button label={helpLabel} variant="secondary" icon="message-text-outline" block onPress={showHelp} testID="ask-lead" /> : null}
            {view.symptom && view.steps.length === 0 && !showCard ? (
              <View style={styles.symptom}>
                <Text variant="kicker" tone="secondary">
                  {commonText.symptom}
                </Text>
                <Text variant="body">{view.symptom}</Text>
              </View>
            ) : null}
            {showCard && !card.escalation && <Button label={visitText.cannotCheck} icon="shield-alert-outline"
              variant="quiet" block onPress={() => setSheet('skip')} testID="cannot-check" />}
            {lead && view.status === 'active' && !waiting ? (
              <PressableScale onPress={() => setSheet('hypotheses')} accessibilityRole="button"
                accessibilityLabel={visitText.showCauses} style={styles.lead} testID="hypothesis-pill">
                <Icon name="lightbulb-on-outline" size={20} tint={color.action.primary} />
                <Text variant="subhead" style={[styles.bold, styles.flex]}>{visitText.showCauses}</Text>
                <Icon name="chevron-right" size={18} tint={color.action.primary} />
              </PressableScale>
            ) : null}
            {tools}
          </View>
        </ScrollView>}
      </View>

      <DraftExitSheet kind="reading" exit={input} />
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
      {earlierAnswer ? (
        <EarlierAnswer step={view.steps.find(step => step.card.seq === earlierAnswer.step)} text={earlierAnswer.text}
          onClose={() => setSheet(null)}
          saveNote={active ? async text => {
            const result = await live.send({ id: uuidv7(), kind: 'note', payload: { v: 1, text } });
            if (result.state === 'rejected') throw new Error(result.message);
            toast(result.state === 'queued' ? visitText.noteSaved : visitText.noteAdded);
          } : undefined} />
      ) : card && card.kind !== 'test' ? (
        <TextSheet
          key={`text-${card.seq}`}
          onChange={changeAnswer}
          visible={sheet === 'text'}
          onClose={() => setSheet(null)}
          title={visitText.yourAnswer}
          subtitle={card.title}
          label={commonText.answer}
          placeholder={visitText.findings}
          maxLength={4000}
          confirmLabel={visitText.sendAnswer}
          onSubmit={(text) => answer({ id: uuidv7(), kind: 'answer', payload: { v: 1, for_card_seq: card.seq, text } })}
          testID="text-answer"
        />
      ) : null}
      {card ? (
        <ReasonSheet<SkipReason>
          key={`skip-${card.seq}`}
          visible={sheet === 'skip'}
          onClose={() => setSheet(null)}
          title={visitText.skipTitle}
          subtitle={visitText.skipHint}
          reasons={skipReasonLabels}
          stopReason="unsafe"
          noteLabel={visitText.optionalNote}
          noteMax={1000}
          confirmLabel={visitText.skipStep}
          onSubmit={(reason, note) => answer({ id: uuidv7(), kind: 'skip', payload: note ? { v: 1, for_card_seq: card.seq, reason, note } : { v: 1, for_card_seq: card.seq, reason } })}
          testID="skip"
        />
      ) : null}
      {card ? (
        <ReasonSheet<FeedbackReason>
          key={`feedback-${card.seq}-${feedbackEntry}`}
          visible={sheet === 'feedback'}
          onClose={() => setSheet(null)}
          title={view.conclusion ? visitText.flagCause : visitText.feedbackTitle}
          subtitle={visitText.feedbackHint}
          reasons={feedbackReasonLabels}
          stopReason="unsafe_suggestion"
          noteLabel={visitText.moreFeedback}
          noteMax={1000}
          confirmLabel={allowAlternative && alternative ? visitText.sendAndChange : visitText.sendFeedback}
          onSubmit={(reason, note) => {
            answer({
              id: uuidv7(),
              kind: 'feedback',
              payload: { v: 1, for_card_seq: card.seq, reason, ...(note ? { note } : {}), request_alternative: reason !== 'unsafe_suggestion' && !!allowAlternative && alternative },
            }, [], (sent) => {
              setFeedbackEntry(entry => entry + 1);
              setAlternative(true);
              toast(sent ? visitText.feedbackSent : visitText.feedbackSaved);
            });
          }}
          testID="feedback"
        >
          {allowAlternative && <PressableScale onPress={() => setAlternative((a) => !a)} accessibilityRole="switch" accessibilityLabel={visitText.suggestDifferent} aria-checked={alternative} style={styles.toggle}>
            <Icon name={alternative ? 'checkbox-marked' : 'checkbox-blank-outline'} size={26} tint={color.action.primary} />
            <Text variant="bodyStrong" style={styles.flex}>
              {visitText.suggestDifferent}
            </Text>
          </PressableScale>}
        </ReasonSheet>
      ) : null}
      <TextSheet
        key={`note-${noteEntry}`}
        visible={sheet === 'note'}
        onClose={() => setSheet(null)}
        title={visitText.addNoteLong}
        subtitle={card?.technician_stopped ? undefined : visitText.noteDetail}
        label={commonText.note}
        placeholder={visitText.noteExample}
        maxLength={4000}
        confirmLabel={visitText.addNote}
        onSubmit={(text) => answer({ id: uuidv7(), kind: 'note', payload: { v: 1, text } }, [], (sent) => {
          setNoteEntry(entry => entry + 1);
          toast(sent ? visitText.noteAdded : visitText.noteSaved);
        })}
        testID="note"
      />
      <TextSheet
        visible={sheet === 'reject'}
        onClose={() => setSheet(null)}
        title={visitText.rejectTitle}
        subtitle={visitText.rejectHint}
        label={commonText.reason}
        placeholder={visitText.rejectExample}
        maxLength={2000}
        confirmLabel={visitText.keepDiagnosing}
        onSubmit={(reason) => void reject(reason)}
        testID="reject"
      />
      <ReasonSheet
        visible={sheet === 'abandon'}
        onClose={() => setSheet(null)}
        title={visitText.endTitle}
        subtitle={hasDraftToRemove ? visitText.endWithDraft : visitText.endDetail}
        reasons={abandonReasonLabels}
        noteLabel={visitText.optionalNote}
        noteMax={2000}
        confirmLabel={hasDraftToRemove ? visitText.deleteDraftAndEnd : commonText.endDiagnosis}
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
          title={visitText.correctReading}
          context={unitName}
          onSubmit={(quantity, confirmed) => correct(quantity, null, confirmed)}
        />
      ) : correctable && !conflict && !editReading && sheet === 'correct' ? (
        <TextSheet
          key={`correct-${correctable.card.seq}`}
          visible={sheet === 'correct'}
          onClose={() => setSheet(null)}
          title={visitText.correctAnswer}
          subtitle={correctable.card.title}
          label={visitText.correctedAnswer}
          initial={responseText(correctable.correctedBy ?? correctable.response)}
          maxLength={4000}
          onChange={(draft) => { if (editing) setEditing({ ...editing, draft }); }}
          confirmLabel={visitText.sendCorrection}
          onSubmit={(text) => correct(null, text)}
        />
      ) : null}
      <HypothesesSheet visible={sheet === 'hypotheses'} onClose={() => setSheet(null)} hypotheses={view.hypotheses} />
      <MenuSheet visible={sheet === 'menu'} onClose={() => setSheet(null)} title={commonText.diagnosis} items={menu} />
      <VisitGallery sessionId={id} log={{
        visible: showHistory, subtitle: ending ? visitText.ended(dateTime(ending.client_created_at ?? ending.created_at)) : site ?? unitName,
        onClose: ended && history === 'show' ? leave : () => setShowHistory(false),
      }}>
        <VisitLogContents view={view} entries={entries} saved={savedVisit} equipment={equipment} jobAssetId={job.data?.asset_id}
          correction={correctable && !correcting ? { seq: correctable.card.seq, open: () => { setShowHistory(false); openCorrection(); } } : undefined} />
      </VisitGallery>
      <MenuSheet visible={sheet === 'differentFinding'} onClose={() => setSheet(null)} title={visitText.disagree} items={[
        { icon: 'clipboard-check-outline', label: visitText.writeFindings, onPress: () => router.push({ pathname: '/session/[id]/close', params: { id, manual: '1' } }) },
        { icon: 'comment-question-outline', label: visitText.askAgain, onPress: () => setSheet('reject') },
      ]} />
      <CameraModal visible={camera !== null} onClose={() => setCamera(null)}>
        {camera ? <FramedCamera
          title={camera === 'answer' ? visitText.inspect : visitText.photo}
          hint={camera === 'answer' && card ? card.title : visitText.photograph}
          detail={visitText.allowCamera}
          aspect={1.42}
          onCaptured={photo}
          onManual={() => { setCamera(null); setSheet(camera === 'answer' ? 'text' : 'note'); }}
          manualLabel={camera === 'answer' ? commonText.type : visitText.writeNote}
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
  readingControls: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  conclusionActions: { marginTop: 'auto', gap: 4, paddingTop: 16 },
  tools: { marginTop: 'auto', flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 2, width: '100%', minHeight: 58 },
  tool: { flex: 1, minWidth: 45, minHeight: 55, alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: space.xs },
  stopped: { gap: space.md },
  symptom: { gap: space.xs },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56 },
});
