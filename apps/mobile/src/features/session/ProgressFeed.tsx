import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import Animated, { Easing, FadeIn, FadeInDown, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import type { ProgressStage } from '@/api/schemas';
import { Button, color, Icon, space, Text } from '@/ui';
import { useNow } from '@/ui/clock';

import type { ProgressStep, StreamStatus } from './useSessionLive';

export const stageLabels: Record<ProgressStage, string> = {
  waiting: 'Waiting for the assistant',
  looking_up_fault_code: 'Looking up the fault code',
  searching_manual: 'Searching the manual',
  reading_pages: 'Reading manual pages',
  checking_prior_fixes: 'Checking past fixes on this model',
  checking_asset_history: 'Checking this unit’s history',
  writing: 'Writing the next step',
};

/** Seconds before offering to stop waiting (design/09-interaction.md). */
const patienceMs = 10_000;

function Thinking() {
  const reduceMotion = useReducedMotion();
  const pulse = useSharedValue(0);
  useEffect(() => {
    if (!reduceMotion) {
      pulse.set(withRepeat(withTiming(1, { duration: 1100, easing: Easing.inOut(Easing.quad) }), -1, true));
    }
  }, [pulse, reduceMotion]);
  const ring = useAnimatedStyle(() => ({ transform: [{ scale: 1 + pulse.get() * 0.18 }], opacity: 0.35 - pulse.get() * 0.2 }));
  return (
    <View style={styles.thinking}>
      <Animated.View style={[styles.ring, ring]} />
      <View style={styles.core}>
        <Icon name="creation" size={30} tint={color.action.onPrimary} />
      </View>
    </View>
  );
}

type Props = {
  progress: ProgressStep[];
  stream: StreamStatus;
  /** Answers saved on the phone that have not reached the server. */
  queued: number;
  online: boolean;
  lastAnswer: string | null;
  /** The technician stopped waiting: the stream is closed until they refresh. */
  detached: boolean;
  onStopWaiting: () => void;
};

export function ProgressFeed({ progress, stream, queued, online, lastAnswer, detached, onStopWaiting }: Props) {
  const now = useNow(true);
  const [since] = useState(now);
  const slow = now - since > patienceMs;

  if (queued > 0 && (!online || stream === 'idle')) {
    return (
      <Animated.View entering={FadeIn.duration(200)} style={styles.root} testID="queued-answer">
        <View style={[styles.core, styles.offlineCore]}>
          <Icon name="cloud-check-outline" size={30} tint={color.text.inverse} />
        </View>
        <Text variant="title2" align="center">
          Saved on this phone
        </Text>
        <Text variant="body" tone="secondary" align="center">
          {online ? 'Sending your answer now.' : 'The next step comes when you are back online. Your answer is safe.'}
        </Text>
        {lastAnswer ? (
          <Text variant="callout" tone="muted" align="center">
            {`You recorded: ${lastAnswer}`}
          </Text>
        ) : null}
      </Animated.View>
    );
  }

  if (detached) {
    return (
      <Animated.View entering={FadeIn.duration(200)} style={styles.root} testID="detached">
        <View style={[styles.core, styles.offlineCore]}>
          <Icon name="timer-sand" size={30} tint={color.text.inverse} />
        </View>
        <Text variant="title2" align="center">
          Still working in the background
        </Text>
        <Text variant="body" tone="secondary" align="center">
          Pull down to refresh, or add a note or photo from the menu.
        </Text>
      </Animated.View>
    );
  }

  const steps: ProgressStep[] = progress.length > 0 ? progress : [{ stage: 'waiting', at: since }];
  return (
    <Animated.View entering={FadeIn.duration(200)} style={styles.root} testID="progress-feed" accessibilityLiveRegion="polite">
      <Thinking />
      <Text variant="title2" align="center">
        Working out the next step
      </Text>
      {lastAnswer ? (
        <Text variant="callout" tone="secondary" align="center">
          {`You recorded: ${lastAnswer}`}
        </Text>
      ) : null}
      <View style={styles.stages}>
        {steps.map((step, index) => {
          const current = index === steps.length - 1;
          return (
            <Animated.View key={step.stage} entering={FadeInDown.duration(240).reduceMotion(ReduceMotion.System)} style={styles.stage}>
              {current ? <ActivityIndicator size="small" color={color.action.primary} /> : <Icon name="check-circle" size={20} tint={color.verified.text} />}
              <View style={styles.flex}>
                <Text variant={current ? 'bodyStrong' : 'callout'} tone={current ? 'primary' : 'secondary'}>
                  {stageLabels[step.stage]}
                </Text>
                {step.detail ? (
                  <Text variant="footnote" tone="muted">
                    {step.detail}
                  </Text>
                ) : null}
              </View>
            </Animated.View>
          );
        })}
      </View>
      {stream === 'reconnecting' ? (
        <Text variant="footnote" tone="muted" align="center">
          Reconnecting…
        </Text>
      ) : null}
      {slow ? (
        <Animated.View entering={FadeIn.duration(300)} style={styles.slow}>
          <Text variant="callout" tone="secondary" align="center">
            Taking longer than usual. DuctDelta keeps working even if you stop waiting.
          </Text>
          <Button label="Stop waiting" variant="quiet" onPress={onStopWaiting} testID="stop-waiting" />
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { alignItems: 'center', gap: space.md, paddingVertical: space.xxl },
  thinking: { width: 96, height: 96, alignItems: 'center', justifyContent: 'center', marginBottom: space.sm },
  ring: { position: 'absolute', width: 96, height: 96, borderRadius: 48, backgroundColor: color.action.primary },
  core: { width: 68, height: 68, borderRadius: 34, backgroundColor: color.action.primary, alignItems: 'center', justifyContent: 'center' },
  offlineCore: { backgroundColor: color.offline.bg, marginBottom: space.sm },
  stages: { alignSelf: 'stretch', gap: space.md, paddingTop: space.md, paddingHorizontal: space.sm },
  stage: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  flex: { flex: 1, gap: 2 },
  slow: { alignItems: 'center', gap: space.xs, paddingTop: space.md },
});
