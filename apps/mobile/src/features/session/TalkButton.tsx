import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, FadeOutDown, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { color, haptics, Icon, PressableScale, radius, space, Text, useToast } from '@/ui';

/** Mono AAC at 64 kbps: clear speech, small uploads on a weak signal. */
const voicePreset = { ...RecordingPresets.HIGH_QUALITY, numberOfChannels: 1, bitRate: 64_000, isMeteringEnabled: true };
/** The server accepts clips up to 120 s. */
const maxSeconds = 119;
const minMs = 700;
/** A press shorter than this is a tap: tap to start, tap again to send. */
const tapMs = 400;

export type VoiceClip = { uri: string; durationMs: number };

type Phase = 'idle' | 'starting' | 'holding' | 'toggled' | 'stopping';

function clock(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * Hold to talk, release to send. A quick tap starts a hands-free recording
 * that the next tap sends, which also suits screen readers.
 */
export function TalkButton({ onRecorded, disabled, label = 'Hold to talk' }: { onRecorded: (clip: VoiceClip) => void; disabled?: boolean; label?: string }) {
  const toast = useToast();
  const recorder = useAudioRecorder(voicePreset);
  const status = useAudioRecorderState(recorder, 100);
  const [phase, setPhase] = useState<Phase>('idle');
  const pressedAt = useRef(0);
  const starting = useRef<Promise<boolean> | null>(null);
  const current = useRef<Phase>('idle');

  function go(next: Phase) {
    current.current = next;
    setPhase(next);
  }

  async function begin(): Promise<boolean> {
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        toast('Allow the microphone in Settings to answer by voice.', 'warning');
        return false;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record({ forDuration: maxSeconds });
      haptics.firm();
      return true;
    } catch {
      toast('The microphone is not available right now.', 'warning');
      return false;
    }
  }

  async function finish() {
    go('stopping');
    const durationMs = recorder.getStatus().durationMillis;
    try {
      await recorder.stop();
    } finally {
      await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
    }
    const uri = recorder.uri;
    go('idle');
    if (!uri || durationMs < minMs) {
      toast('Hold the button while you talk.', 'info');
      return;
    }
    haptics.success();
    onRecorded({ uri, durationMs });
  }

  function onPressIn() {
    if (current.current === 'toggled') {
      void finish();
      return;
    }
    if (current.current !== 'idle') {
      return;
    }
    pressedAt.current = Date.now();
    go('starting');
    starting.current = begin().then((ok) => {
      if (!ok) {
        go('idle');
      } else if (current.current === 'starting') {
        go('holding');
      }
      return ok;
    });
  }

  async function onPressOut() {
    if (current.current === 'stopping' || current.current === 'idle' || current.current === 'toggled') {
      return;
    }
    const ok = await starting.current;
    if (!ok) {
      return;
    }
    if (Date.now() - pressedAt.current < tapMs) {
      go('toggled');
      return;
    }
    await finish();
  }

  const recording = phase === 'holding' || phase === 'toggled';
  return (
    <>
      {recording ? <RecordingPill durationMs={status.durationMillis} metering={status.metering} toggled={phase === 'toggled'} /> : null}
      <PressableScale
        onPressIn={onPressIn}
        onPressOut={() => void onPressOut()}
        disabled={disabled}
        depth={0.94}
        accessibilityRole="button"
        accessibilityLabel={recording ? 'Stop and send voice answer' : 'Answer by voice'}
        accessibilityHint="Tap to start recording, tap again to send. Or hold while you talk."
        style={[styles.button, recording && styles.buttonOn, disabled && styles.disabled]}
        testID="talk"
      >
        <Icon name={recording ? 'stop' : 'microphone'} size={26} tint={recording ? color.text.inverse : color.action.onSecondary} />
        <Text variant="footnote" style={[styles.label, recording && styles.labelOn]} chrome numberOfLines={1}>
          {recording ? (phase === 'toggled' ? 'Tap to send' : 'Release') : label}
        </Text>
      </PressableScale>
    </>
  );
}

function RecordingPill({ durationMs, metering, toggled }: { durationMs: number; metering?: number; toggled: boolean }) {
  const reduceMotion = useReducedMotion();
  const blink = useSharedValue(1);
  useEffect(() => {
    if (!reduceMotion) {
      blink.set(withRepeat(withTiming(0.25, { duration: 600 }), -1, true));
    }
  }, [blink, reduceMotion]);
  const dot = useAnimatedStyle(() => ({ opacity: blink.get() }));
  // Metering is dBFS (-160 to 0); speech sits around -50 to -10.
  const level = metering === undefined ? 0.3 : Math.max(0.08, Math.min(1, (metering + 55) / 45));
  const remaining = maxSeconds * 1000 - durationMs;
  return (
    <Animated.View
      entering={FadeInDown.duration(160).reduceMotion(ReduceMotion.System)}
      exiting={FadeOutDown.duration(120)}
      style={styles.pill}
      pointerEvents="none"
      accessibilityLiveRegion="polite"
    >
      <Animated.View style={[styles.dot, dot]} />
      <Text variant="headline" tone="inverse" style={styles.tabular} chrome>
        {clock(durationMs)}
      </Text>
      <View style={styles.level}>
        <View style={[styles.levelFill, { width: `${Math.round(level * 100)}%` }]} />
      </View>
      <Text variant="footnote" tone="inverse" chrome>
        {remaining < 10_000 ? `${Math.ceil(remaining / 1000)} s left` : toggled ? 'Tap to send' : 'Release to send'}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  button: {
    minWidth: 72,
    minHeight: 64,
    paddingHorizontal: space.sm,
    borderRadius: radius.button,
    backgroundColor: color.action.secondaryBg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  buttonOn: { backgroundColor: color.danger.solid },
  disabled: { opacity: 0.45 },
  label: { color: color.action.onSecondary, fontWeight: '700' },
  labelOn: { color: color.text.inverse },
  pill: {
    position: 'absolute',
    left: space.xl,
    right: space.xl,
    bottom: '100%',
    marginBottom: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: color.offline.bg,
    borderRadius: radius.pill,
    paddingHorizontal: space.xl,
    paddingVertical: space.md,
  },
  dot: { width: 12, height: 12, borderRadius: 6, backgroundColor: '#FF5C4D' },
  tabular: { fontVariant: ['tabular-nums'] },
  level: { flex: 1, height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.2)', overflow: 'hidden' },
  levelFill: { height: '100%', borderRadius: 3, backgroundColor: '#FFFFFF' },
});
