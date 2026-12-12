import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import type { ProgressStage, StoredStepCard } from '@/api/schemas';
import { CheckConnection } from '@/features/sync/CheckConnection';
import { Button, color, Icon, Text, type IconName } from '@/ui';
import { useNow } from '@/ui/clock';

import { Citations } from './StepCardView';
import type { ProgressStep, StreamStatus } from './useSessionLive';

export const stageLabels: Record<ProgressStage, string> = {
  waiting: 'Waiting for the assistant',
  looking_up_fault_code: 'Looking up the fault code',
  searching_manual: 'Searching the manual',
  reading_pages: 'Reading manual pages',
  checking_prior_fixes: 'Checking past fixes on this model',
  checking_asset_history: 'Checking this unit’s history',
  writing: 'Preparing your check',
};

/** Seconds before offering to stop waiting (design/09-interaction.md). */
const patienceMs = 10_000;

type Props = {
  progress: ProgressStep[];
  stream: StreamStatus;
  waitingToSend: boolean;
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

export function ProgressFeed({ progress, stream, waitingToSend, retrying, retryAllowedAt, online, lastAnswer, lastCard, detached, onStopWaiting, onResume, onSync, onViewQueue }: Props) {
  const now = useNow(true);
  const [since] = useState(now);
  const slow = now - since > patienceMs;

  if (!online || (waitingToSend && (stream === 'idle' || retrying))) {
    const delayed = online && (retryAllowedAt ?? 0) > now;
    const copy = delayed ? 'The server asked us to wait. Your answer will send automatically.'
      : online ? 'Your answer is saved. Keep this screen open to continue the visit.'
      : waitingToSend ? 'Your answer will send automatically when you reconnect. The next check needs a connection.'
      : 'Your earlier answers are saved. The next check needs a connection.';
    return (
      <View style={styles.root} testID={waitingToSend ? 'queued-answer' : 'offline-wait'} accessibilityLiveRegion="polite">
        <ProgressTitle icon={online ? 'cloud-upload-outline' : 'wifi-off'} title={waitingToSend ? 'Saved on this phone' : 'Waiting for a connection'} copy={copy} />
        {lastAnswer ? <SavedAnswer answer={lastAnswer} /> : null}
        {lastCard ? <Citations card={lastCard} compact /> : null}
        <View style={styles.actions}>
          {!online ? <CheckConnection /> : !delayed && (
            <Button label="Send and continue" iconRight="arrow-right" size="large" block onPress={onSync} />
          )}
          <Button label="View saved work" size="large" block variant={delayed ? 'primary' : 'quiet'} onPress={onViewQueue} />
        </View>
      </View>
    );
  }

  if (detached) {
    return (
      <View style={styles.root} testID="detached" accessibilityLiveRegion="polite">
        <ProgressTitle icon="clock-outline" title="Check in progress" copy="Your place is saved. Return to this visit when the check is ready." />
        {lastAnswer ? <SavedAnswer answer={lastAnswer} /> : null}
        <View style={styles.actions}>
          <Button label="Open check" iconRight="arrow-right" size="large" block onPress={onResume} />
        </View>
      </View>
    );
  }

  const sending = waitingToSend && !progress.length;
  const steps: ProgressStep[] = progress.length > 0 ? progress : [{ stage: 'waiting', at: since }];
  const reconnecting = stream === 'reconnecting';
  return (
    <View style={styles.root} testID="progress-feed" accessibilityLiveRegion="polite">
      <ProgressTitle
        title={reconnecting ? 'Reconnecting' : slow ? 'Still working' : sending ? 'Sending your answer' : 'Preparing your check'}
        copy={reconnecting ? 'The connection dropped while preparing a check. Your saved answers are here.' : slow ? 'The next check is taking longer than usual. Your earlier answers are saved.' : undefined}
        icon={reconnecting ? 'refresh' : undefined}
      />
      {lastAnswer ? <SavedAnswer answer={lastAnswer} /> : null}
      <View>
        {steps.map((step, index) => {
          const current = index === steps.length - 1;
          return (
            <View key={step.stage} style={styles.stage}>
              <View style={styles.stageIcon}>
                {current ? <ActivityIndicator size="small" color={color.action.primary} /> : <Icon name="check" size={20} tint={color.verified.text} />}
              </View>
              <View style={styles.flex}>
                <Text variant={current ? 'bodyStrong' : 'callout'} tone={current ? 'primary' : 'secondary'}>{sending ? 'Waiting for confirmation' : stageLabels[step.stage]}</Text>
                {step.detail ? <Text variant="footnote" tone="secondary">{step.detail}</Text> : null}
              </View>
            </View>
          );
        })}
      </View>
      {lastCard ? <Citations card={lastCard} compact /> : null}
      <View style={styles.actions}>
        {reconnecting ? <Button label="Try again" iconRight="refresh" size="large" block onPress={onResume} /> : null}
        <Button label={slow ? 'Stop waiting' : 'Continue in background'} variant={reconnecting ? 'quiet' : 'primary'} iconRight={reconnecting ? undefined : 'arrow-right'} size="large" block onPress={onStopWaiting} testID="stop-waiting" />
      </View>
    </View>
  );
}

function SavedAnswer({ answer }: { answer: string }) {
  return (
    <View style={styles.saved}>
      <Icon name="check-all" size={20} tint={color.verified.text} />
      <Text variant="subhead" style={styles.flex}>{`You recorded: ${answer}`}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, gap: 18, paddingTop: 16 },
  titleBlock: { gap: 9 },
  badge: { width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: color.action.secondaryBg },
  stage: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, minHeight: 58, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.border.subtle },
  stageIcon: { width: 38, height: 38, borderRadius: 12, backgroundColor: color.bg.surface, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1, gap: 2 },
  saved: { flexDirection: 'row', gap: 10, minHeight: 48, alignItems: 'center', padding: 12, borderRadius: 14, backgroundColor: color.bg.surface },
  actions: { flex: 1, justifyContent: 'flex-end', gap: 6 },
});
