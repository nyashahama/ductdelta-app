import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import type { ProgressStage, StoredStepCard } from '@/api/schemas';
import { CheckConnection } from '@/features/sync/CheckConnection';
import { commonText, syncText, visitText } from '@/messages';
import { Button, color, Icon, PressableScale, Text, type IconName } from '@/ui';
import { useNow } from '@/ui/clock';

import { Citations } from './StepCardView';
import type { ProgressStep, StreamStatus } from './useSessionLive';

export const stageLabels: Record<ProgressStage, string> = {
  waiting: visitText.waitingAssistant,
  looking_up_fault_code: visitText.lookupCode,
  searching_manual: visitText.searchManualProgress,
  reading_pages: visitText.readManual,
  checking_prior_fixes: visitText.checkPastFixes,
  checking_asset_history: visitText.checkHistory,
  writing: visitText.writingStep,
};

/** Seconds before offering to stop waiting (design/09-interaction.md). */
const patienceMs = 10_000;

type Props = {
  progress: ProgressStep[];
  stream: StreamStatus;
  waitingToSend: boolean;
  sendingVoice: boolean;
  retrying: boolean;
  retryAllowedAt: number | null;
  online: boolean;
  lastAnswer: string | null;
  lastCard: StoredStepCard | null;
  detached: boolean;
  onStopWaiting: () => void;
  onResume: () => void;
  onSync: () => void;
  onViewQueue: () => void;
  onVisitLog: () => void;
};

function ProgressTitle({ title, copy, icon }: { title: string; copy?: string; icon?: IconName }) {
  return (
    <View style={styles.titleBlock}>
      {icon ? <View style={styles.badge}><Icon name={icon} size={23} tint={color.action.primary} /></View> : null}
      <Text variant="display" accessibilityRole="header">{title}</Text>
      {copy ? <Text variant="body" tone="secondary">{copy}</Text> : null}
    </View>
  );
}

export function ProgressFeed({
  progress, stream, waitingToSend, sendingVoice, retrying, retryAllowedAt, online, lastAnswer, lastCard, detached,
  onStopWaiting, onResume, onSync, onViewQueue, onVisitLog,
}: Props) {
  // The new recording has no transcript yet. A previous answer would
  // sound like the result of this recording.
  const preview = !sendingVoice && lastAnswer ? <SavedAnswer answer={lastAnswer} onPress={onVisitLog} /> : null;
  const now = useNow(true);
  const [since] = useState(now);
  const slow = now - since > patienceMs;

  if (!online || (waitingToSend && (stream === 'idle' || retrying))) {
    const delayed = online && (retryAllowedAt ?? 0) > now;
    const copy = delayed ? visitText.waitRateLimit
      : online ? visitText.waitKeepOpen
      : waitingToSend ? visitText.autoSend
      : visitText.offlineNext;
    return (
      <View style={styles.root} testID={waitingToSend ? 'queued-answer' : 'offline-wait'} accessibilityLiveRegion="polite">
        <ProgressTitle icon={online ? 'cloud-upload-outline' : 'wifi-off'} title={waitingToSend ? syncText.savedOnPhone : commonText.waitingConnection} copy={copy} />
        {preview}
        {lastCard ? <Citations card={lastCard} compact /> : null}
        <View style={styles.actions}>
          {!online ? <CheckConnection /> : !delayed && (
            <Button label={visitText.sendContinue} iconRight="arrow-right" size="large" block onPress={onSync} />
          )}
          <Button label={visitText.savedWork} size="large" block variant={delayed ? 'primary' : 'quiet'} onPress={onViewQueue} />
        </View>
      </View>
    );
  }

  if (detached) {
    return (
      <View style={styles.root} testID="detached" accessibilityLiveRegion="polite">
        <ProgressTitle icon="clock-outline" title={visitText.inProgress} copy={visitText.backgroundHint} />
        {preview}
        <View style={styles.actions}>
          <Button label={visitText.openCheck} iconRight="arrow-right" size="large" block onPress={onResume} />
        </View>
      </View>
    );
  }

  const sending = (sendingVoice || waitingToSend) && !progress.length;
  const steps: ProgressStep[] = progress.length > 0 ? progress : [{ stage: 'waiting', at: since }];
  const reconnecting = stream === 'reconnecting';
  return (
    <View style={styles.root} testID="progress-feed" accessibilityLiveRegion="polite">
      <ProgressTitle
        title={sendingVoice ? visitText.sendingVoice
          : reconnecting ? visitText.reconnecting : slow ? visitText.working : sending ? visitText.sending : visitText.prepare}
        copy={reconnecting ? visitText.connectionDropped : slow ? visitText.takingLong : undefined}
        icon={reconnecting ? 'refresh' : undefined}
      />
      {preview}
      <View>
        {steps.map((step, index) => {
          const current = index === steps.length - 1;
          return (
            <View key={step.stage} style={styles.stage}>
              <View style={styles.stageIcon}>
                {current ? <ActivityIndicator size="small" color={color.action.primary} /> : <Icon name="check" size={20} tint={color.verified.text} />}
              </View>
              <View style={styles.flex}>
                <Text variant={current ? 'bodyStrong' : 'callout'} tone={current ? 'primary' : 'secondary'}>{sending ? visitText.waitingConfirmation : stageLabels[step.stage]}</Text>
                {step.detail ? <Text variant="footnote" tone="secondary">{step.detail}</Text> : null}
              </View>
            </View>
          );
        })}
      </View>
      {lastCard ? <Citations card={lastCard} compact /> : null}
      <View style={styles.actions}>
        {reconnecting ? <Button label={commonText.tryAgain} iconRight="refresh" size="large" block onPress={onResume} /> : null}
        <Button label={slow ? visitText.stopWaiting : visitText.continueBackground} variant={reconnecting ? 'quiet' : 'primary'} iconRight={reconnecting ? undefined : 'arrow-right'} size="large" block onPress={onStopWaiting} testID="stop-waiting" />
      </View>
    </View>
  );
}

function SavedAnswer({ answer, onPress }: { answer: string; onPress: () => void }) {
  const label = visitText.youRecorded(answer);
  return (
    <PressableScale style={styles.saved} accessibilityRole="button" accessibilityLabel={label}
      accessibilityHint={commonText.viewLog} onPress={onPress}>
      <Icon name="check-all" size={20} tint={color.verified.text} />
      <Text variant="subhead" style={styles.flex} numberOfLines={3}>{label}</Text>
      <Icon name="chevron-right" size={20} tint={color.text.secondary} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, gap: 18, paddingTop: 16 },
  titleBlock: { gap: 9 },
  badge: { width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: color.action.secondaryBg },
  stage: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, minHeight: 58, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.border.subtle },
  stageIcon: { width: 38, height: 38, borderRadius: 12, backgroundColor: color.bg.surface, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1, minWidth: 0, gap: 2 },
  saved: { flexDirection: 'row', gap: 10, minHeight: 48, alignItems: 'center', padding: 12, borderRadius: 14, backgroundColor: color.bg.surface },
  actions: { flex: 1, justifyContent: 'flex-end', gap: 6 },
});
