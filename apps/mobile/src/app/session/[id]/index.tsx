import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Modal, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { describeError } from '@/api/errors';
import { uuidv7 } from '@/api/ids';
import type { FeedbackReason, Quantity, SkipReason, TechEventInput } from '@/api/schemas';
import { voiceSupported } from '@/config';
import { FramedCamera } from '@/features/capture/FramedCamera';
import type { CapturedPhoto } from '@/features/capture/photo';
import { useJob } from '@/features/jobs/queries';
import { HypothesesSheet, MenuSheet, ReasonSheet, TextSheet } from '@/features/session/AnswerSheets';
import { ConclusionCard } from '@/features/session/ConclusionCard';
import { leadingHypothesis } from '@/features/session/model';
import { ProgressFeed } from '@/features/session/ProgressFeed';
import { ReadingSheet } from '@/features/session/ReadingSheet';
import { responseText, StepHistory } from '@/features/session/StepHistory';
import { StepCardView } from '@/features/session/StepCardView';
import { TalkButton, type VoiceClip } from '@/features/session/TalkButton';
import { useSessionLive, useSessionQuery } from '@/features/session/useSessionLive';
import { SyncBanner } from '@/features/sync/SyncBanner';
import { keepFile } from '@/offline/files';
import { useOnline } from '@/offline/network';
import { localRefPrefix, type AttachmentInput } from '@/offline/outbox';
import { Banner, Button, color, EmptyState, haptics, Icon, IconButton, Loading, Meter, PressableScale, radius, shadow, space, Text, useToast, type IconName } from '@/ui';
import { abandonReasonLabels, equipmentName, feedbackReasonLabels, percent, skipReasonLabels } from '@/ui/format';

type SheetName = 'reading' | 'text' | 'skip' | 'feedback' | 'note' | 'abandon' | 'reject' | 'hypotheses' | 'menu' | 'correct';

export default function SessionScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  // "Stop waiting" detaches the stream until the session moves on.
  const [detachedAt, setDetachedAt] = useState<number | null>(null);
  const cachedLastSeq = useSessionQuery(id).data?.events.reduce((max, e) => Math.max(max, e.seq), 0) ?? null;
  const detached = detachedAt !== null && detachedAt === cachedLastSeq;
  const live = useSessionLive(id, { detached });
  const { view, query } = live;
  const job = useJob(live.jobId ?? undefined);
  const online = useOnline();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const [camera, setCamera] = useState(false);
  const [sentFor, setSentFor] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [alternative, setAlternative] = useState(true);
  const [deciding, setDeciding] = useState(false);

  const unitName = equipmentName(job.data?.asset) ?? 'Diagnosis';
  const header = (
    <Stack.Screen
      options={{
        title: unitName,
        headerRight: () => <IconButton icon="dots-horizontal-circle-outline" label="More actions" onPress={() => setSheet('menu')} testID="session-menu" />,
      }}
    />
  );

  if (!view) {
    return (
      <>
        {header}
        {query.isPending ? (
          <Loading label="Loading diagnosis" />
        ) : (
          <EmptyState icon="stethoscope" title="Diagnosis not available" message={query.error ? describeError(query.error) : undefined} actionLabel="Try again" onAction={() => void query.refetch()} />
        )}
      </>
    );
  }

  const card = view.awaiting ?? null;
  const waiting = view.pending || (sentFor !== null && card?.seq === sentFor);
  const showCard = view.position === 'card' && card && !waiting;
  const lead = leadingHypothesis(view.hypotheses);
  const lastStep = [...view.steps].reverse().find((s) => s.response);
  const lastAnswerText = lastStep ? responseText(lastStep.correctedBy ?? lastStep.response) : null;
  const correctable = view.lastAnswer && view.status === 'active' ? view.steps.find((s) => s.card.seq === view.lastAnswer!.cardSeq) ?? null : null;

  function answer(event: TechEventInput, attachments: AttachmentInput[] = []) {
    setSheet(null);
    setError(null);
    if (card && 'for_card_seq' in event.payload && event.payload.for_card_seq === card.seq) {
      setSentFor(card.seq);
    }
    haptics.press();
    void live.send(event, attachments).then((outcome) => {
      if (outcome.state === 'rejected') {
        setSentFor(null);
        setError(outcome.message);
        haptics.error();
      } else if (outcome.state === 'applied' && event.kind === 'audio') {
        void query.refetch();
      }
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
    setCamera(false);
    if (card) {
      answer({ id: uuidv7(), kind: 'photo', payload: { v: 1, key: captured.localRef, for_card_seq: card.seq } }, [captured]);
    } else {
      answer({ id: uuidv7(), kind: 'photo', payload: { v: 1, key: captured.localRef } }, [captured]);
    }
  }

  async function voice(clip: VoiceClip) {
    const eventId = uuidv7();
    try {
      const kept = await keepFile(clip.uri, `${eventId}.m4a`);
      const attachment: AttachmentInput = { localRef: `${localRefPrefix}${eventId}`, kind: 'audio', contentType: 'audio/mp4', localUri: kept.uri, bytes: kept.bytes };
      answer(
        { id: eventId, kind: 'audio', payload: card ? { v: 1, key: attachment.localRef, duration_ms: Math.round(clip.durationMs), for_card_seq: card.seq } : { v: 1, key: attachment.localRef, duration_ms: Math.round(clip.durationMs) } },
        [attachment],
      );
      toast(online ? 'Voice answer sent' : 'Voice answer saved on this phone');
    } catch (e) {
      setError(describeError(e));
    }
  }

  function correct(quantity: Quantity | null, text: string | null, confirmed = false) {
    const last = view?.lastAnswer;
    if (!last) {
      return;
    }
    const replacement = quantity
      ? { v: 1 as const, for_card_seq: last.cardSeq, quantity, confirmed_out_of_range: confirmed }
      : { v: 1 as const, for_card_seq: last.cardSeq, text: text ?? '' };
    answer({ id: uuidv7(), kind: 'correction', payload: { v: 1, corrects_seq: last.seq, replacement } });
    toast('Correction sent. DuctDelta will rethink from there.');
  }

  async function accept() {
    setDeciding(true);
    try {
      const outcome = await live.decide('accept');
      if (outcome.state === 'rejected') {
        setError(outcome.message);
        return;
      }
      haptics.success();
      router.push({ pathname: '/session/[id]/close', params: { id } });
    } finally {
      setDeciding(false);
    }
  }

  async function reject(reason: string) {
    setSheet(null);
    const outcome = await live.decide('reject', reason);
    if (outcome.state === 'rejected') {
      setError(outcome.message);
    } else {
      toast('DuctDelta will keep diagnosing.');
    }
  }

  async function abandon(reason: keyof typeof abandonReasonLabels, note: string) {
    setSheet(null);
    const outcome = await live.abandon(reason, note || undefined);
    if (outcome.state === 'rejected') {
      setError(outcome.message);
      return;
    }
    toast(outcome.state === 'applied' ? 'Diagnosis ended' : 'Saved on this phone. It will send when you are back online.');
    router.back();
  }

  const active = view.status === 'active' || view.status === 'concluded';
  const menu = [
    ...(card && view.position === 'card' && !waiting
      ? [{ icon: 'flag-outline' as IconName, label: 'This step doesn’t look right', detail: 'Tell DuctDelta and get a different step', onPress: () => setSheet('feedback'), testID: 'menu-feedback' }]
      : []),
    ...(correctable ? [{ icon: 'pencil-outline' as IconName, label: 'Correct my last answer', onPress: () => setSheet('correct') }] : []),
    ...(active ? [{ icon: 'note-plus-outline' as IconName, label: 'Add a note', detail: 'Something DuctDelta should know', onPress: () => setSheet('note'), testID: 'menu-note' }] : []),
    ...(active ? [{ icon: 'camera-plus-outline' as IconName, label: 'Add a photo', onPress: () => setCamera(true) }] : []),
    ...(active ? [{ icon: 'clipboard-check-outline' as IconName, label: 'Close out with what I found', detail: 'Write the fix record now', onPress: () => router.push({ pathname: '/session/[id]/close', params: { id } }) }] : []),
    ...(live.jobId ? [{ icon: 'briefcase-outline' as IconName, label: 'View job', onPress: () => router.push({ pathname: '/job/[id]', params: { id: live.jobId! } }) }] : []),
    ...(active ? [{ icon: 'close-octagon-outline' as IconName, label: 'End diagnosis', detail: 'Stop without a fix record', danger: true, onPress: () => setSheet('abandon'), testID: 'menu-abandon' }] : []),
  ];

  // The one control that answers this card, plus the tools around it.
  const choices = card?.choices ?? [];
  const primary =
    card?.kind === 'test' ? 'reading' : card?.kind === 'inspect' ? 'photo' : choices.length > 0 && choices.length <= 3 ? 'choices' : 'text';
  const footer = showCard ? (
    <View style={[styles.footer, { paddingBottom: insets.bottom + space.md }]}>
      {primary === 'choices' ? (
        <View style={styles.choiceStack}>
          {choices.map((choice) => (
            <Button key={choice} label={choice} variant="secondary" size="large" block onPress={() => choose(choice)} testID={`choice-${choice}`} />
          ))}
        </View>
      ) : null}
      <View style={styles.tools}>
        {primary === 'reading' ? (
          <Button label="Enter reading" icon="numeric" size="large" style={styles.flex} onPress={() => setSheet('reading')} testID="enter-reading" />
        ) : primary === 'photo' ? (
          <Button label="Take photo" icon="camera-outline" size="large" style={styles.flex} onPress={() => setCamera(true)} testID="take-photo" />
        ) : primary === 'text' ? (
          <Button label="Type answer" icon="keyboard-outline" size="large" style={styles.flex} onPress={() => setSheet('text')} testID="type-answer" />
        ) : null}
        {voiceSupported ? <TalkButton onRecorded={(clip) => void voice(clip)} label="Talk" /> : null}
        {primary !== 'text' ? <Tool icon="keyboard-outline" label="Type" onPress={() => setSheet('text')} testID="tool-type" /> : null}
        {primary !== 'photo' ? <Tool icon="camera-outline" label="Photo" onPress={() => setCamera(true)} /> : null}
        <Tool icon="debug-step-over" label="Skip" onPress={() => setSheet('skip')} testID="tool-skip" />
      </View>
    </View>
  ) : view.position === 'concluded' && view.conclusion ? (
    <View style={[styles.footer, { paddingBottom: insets.bottom + space.md }]}>
      <Button label="Accept and close out" icon="check" size="large" block loading={deciding} onPress={accept} testID="accept-conclusion" />
      <Button label="That’s not it" variant="ghost" size="large" block onPress={() => setSheet('reject')} testID="reject-conclusion" />
    </View>
  ) : null;

  return (
    <>
      {header}
      <View style={styles.root}>
        <ScrollView
          contentContainerStyle={[styles.content, { paddingBottom: space.huge }]}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => {
                setDetachedAt(null);
                void query.refetch();
              }}
              tintColor={color.action.primary} colors={[color.action.primary]} />}
        >
          <SyncBanner />
          {lead && view.status === 'active' ? (
            <PressableScale onPress={() => setSheet('hypotheses')} accessibilityRole="button" accessibilityLabel={`Likely: ${lead.cause}, ${percent(lead.likelihood)}. Show all`} style={styles.lead} testID="hypothesis-pill">
              <Icon name="lightbulb-on-outline" size={20} tint={color.action.primary} />
              <View style={styles.flex}>
                <Text variant="subhead" numberOfLines={1}>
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
          {error ? (
            <Banner tone="danger" title="That answer was not accepted">
              {error}
            </Banner>
          ) : null}

          {showCard && card ? (
            <>
              <StepCardView card={card} />
              {choices.length > 3 ? (
                <View style={styles.choiceList}>
                  {choices.map((choice) => (
                    <Button key={choice} label={choice} variant="secondary" size="large" block onPress={() => choose(choice)} testID={`choice-${choice}`} />
                  ))}
                </View>
              ) : null}
            </>
          ) : null}

          {waiting && view.status === 'active' ? (
            <ProgressFeed
              progress={live.progress}
              stream={live.stream}
              queued={live.queuedCount}
              online={online}
              lastAnswer={lastAnswerText}
              detached={detached}
              onStopWaiting={() => setDetachedAt(cachedLastSeq)}
            />
          ) : null}

          {view.position === 'concluded' && view.conclusion ? <ConclusionCard conclusion={view.conclusion} card={card ?? view.card} /> : null}

          {view.position === 'unavailable' && !waiting ? (
            <View style={styles.stopped} testID="assistant-stopped">
              <Banner tone={view.lastError?.code === 'budget_exceeded' ? 'unverified' : 'danger'} title={view.lastError?.code === 'budget_exceeded' ? 'Assistant limit reached' : 'The assistant stopped'}>
                {view.lastError?.code === 'budget_exceeded'
                  ? 'Your company’s assistant budget is used up for now. You can still close out with what you found.'
                  : view.lastError?.message || 'The assistant is unavailable right now. Your answers are saved.'}
              </Banner>
              {view.lastError?.code !== 'budget_exceeded' ? <Button label="Try again" icon="refresh" size="large" block onPress={() => void live.retry()} testID="retry" /> : null}
              <Button label="Close out with what I found" variant="ghost" size="large" block onPress={() => router.push({ pathname: '/session/[id]/close', params: { id } })} />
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
          <StepHistory steps={view.steps} correctableSeq={correctable?.card.seq ?? null} onCorrect={() => setSheet('correct')} />
        </ScrollView>
        {footer}
      </View>

      {card ? (
        <ReadingSheet key={`reading-${card.seq}`} visible={sheet === 'reading'} onClose={() => setSheet(null)} card={card} onSubmit={recordReading} />
      ) : null}
      {card ? (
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
          key={`feedback-${card.seq}`}
          visible={sheet === 'feedback'}
          onClose={() => setSheet(null)}
          title="What’s wrong with this step?"
          subtitle="Your feedback helps DuctDelta get better."
          reasons={feedbackReasonLabels}
          noteLabel="Tell us more"
          noteMax={1000}
          confirmLabel={alternative ? 'Send and get another step' : 'Send feedback'}
          onSubmit={(reason, note) => {
            answer({ id: uuidv7(), kind: 'feedback', payload: note ? { v: 1, for_card_seq: card.seq, reason, note, request_alternative: alternative } : { v: 1, for_card_seq: card.seq, reason, request_alternative: alternative } });
            toast('Thanks. Feedback sent.');
          }}
          testID="feedback"
        >
          <PressableScale onPress={() => setAlternative((a) => !a)} accessibilityRole="switch" accessibilityState={{ checked: alternative }} style={styles.toggle}>
            <Icon name={alternative ? 'checkbox-marked' : 'checkbox-blank-outline'} size={26} tint={color.action.primary} />
            <Text variant="bodyStrong" style={styles.flex}>
              Suggest a different step
            </Text>
          </PressableScale>
        </ReasonSheet>
      ) : null}
      <TextSheet
        visible={sheet === 'note'}
        onClose={() => setSheet(null)}
        title="Add a note"
        subtitle="DuctDelta reads it before the next step."
        label="Note"
        placeholder="e.g. Customer says it started after a storm"
        maxLength={4000}
        confirmLabel="Add note"
        onSubmit={(text) => {
          answer({ id: uuidv7(), kind: 'note', payload: { v: 1, text } });
          toast('Note added');
        }}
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
      {correctable?.response?.kind === 'reading' ? (
        <ReadingSheet
          key={`correct-${correctable.card.seq}`}
          visible={sheet === 'correct'}
          onClose={() => setSheet(null)}
          card={correctable.card}
          initial={(correctable.correctedBy ?? correctable.response).kind === 'reading' ? ((correctable.correctedBy ?? correctable.response) as { quantity: Quantity }).quantity : null}
          title="Correct reading"
          onSubmit={(quantity, confirmed) => correct(quantity, null, confirmed)}
        />
      ) : correctable ? (
        <TextSheet
          key={`correct-${correctable.card.seq}`}
          visible={sheet === 'correct'}
          onClose={() => setSheet(null)}
          title="Correct your answer"
          subtitle={correctable.card.title}
          label="Corrected answer"
          maxLength={4000}
          confirmLabel="Send correction"
          onSubmit={(text) => correct(null, text)}
        />
      ) : null}
      <HypothesesSheet visible={sheet === 'hypotheses'} onClose={() => setSheet(null)} hypotheses={view.hypotheses} />
      <MenuSheet visible={sheet === 'menu'} onClose={() => setSheet(null)} title="Diagnosis" items={menu} />
      <Modal visible={camera} animationType="slide" presentationStyle="fullScreen" onRequestClose={() => setCamera(false)} statusBarTranslucent>
        <FramedCamera
          title={card?.kind === 'inspect' ? 'Inspect' : 'Add photo'}
          hint={card?.kind === 'inspect' ? card.title : 'Photograph what you see'}
          aspect={0.8}
          onCaptured={photo}
          onClose={() => setCamera(false)}
        />
      </Modal>
    </>
  );
}

function Tool({ icon, label, onPress, testID }: { icon: IconName; label: string; onPress: () => void; testID?: string }) {
  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={styles.tool} testID={testID}>
      <Icon name={icon} size={24} tint={color.text.secondary} />
      <Text variant="footnote" tone="secondary" style={styles.bold} chrome>
        {label}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas },
  content: { paddingHorizontal: space.xl, paddingTop: space.md, gap: space.lg, width: '100%', maxWidth: 720, alignSelf: 'center' },
  flex: { flex: 1, gap: 4 },
  bold: { fontWeight: '700' },
  lead: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: color.bg.surface, borderRadius: radius.button, paddingHorizontal: space.lg, paddingVertical: space.md },
  choiceList: { gap: space.sm },
  footer: {
    gap: space.sm,
    paddingHorizontal: space.xl,
    paddingTop: space.md,
    backgroundColor: color.bg.canvas,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.border.subtle,
    ...shadow.bar,
  },
  choiceStack: { gap: space.sm },
  tools: { flexDirection: 'row', alignItems: 'center', gap: space.sm, width: '100%', maxWidth: 720, alignSelf: 'center' },
  tool: { minWidth: 56, minHeight: 64, alignItems: 'center', justifyContent: 'center', gap: 2, paddingHorizontal: space.xs },
  stopped: { gap: space.md },
  symptom: { gap: space.xs },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56 },
});
