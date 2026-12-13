import { useAudioRecorderState } from 'expo-audio';
import { useEffect } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, FadeOutDown, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { commonText, jobText, voiceText } from '@/messages';
import { Button, color, Icon, PressableScale, radius, Sheet, space, Text, useToast } from '@/ui';

import { maxSeconds, useVoiceRecorder, type VoiceClip } from './useVoiceRecorder';

export type { VoiceClip } from './useVoiceRecorder';

function clock(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

const voiceActions = {
  issue: { label: jobText.describeVoice, title: voiceText.recordingIssue, action: voiceText.transcribeRecording, short: voiceText.transcribe, release: voiceText.transcribeVerb },
  answer: { label: voiceText.answer, title: voiceText.recordingAnswer, action: voiceText.sendRecording, short: commonText.send, release: voiceText.sendVerb },
  note: { label: voiceText.note, title: voiceText.recordingNote, action: voiceText.saveNote, short: commonText.save, release: voiceText.saveVerb },
};

/** Hold and release to send, or tap to record hands-free with a choice to discard. */
export function TalkButton({ onRecorded, disabled = false, label = voiceText.holdToTalk, purpose = 'answer' }: {
  onRecorded: (clip: VoiceClip) => void; disabled?: boolean; label?: string; purpose?: keyof typeof voiceActions;
}) {
  const voice = voiceActions[purpose];
  const toast = useToast();
  const { recorder, phase, start, release, send, discard, readyMs } = useVoiceRecorder(disabled, onRecorded);
  const status = useAudioRecorderState(recorder, 200);
  const recording = phase === 'holding' || phase === 'handsFree';
  const ready = phase === 'ready';
  const starting = phase === 'starting';

  function openSettings() {
    discard();
    void Linking.openSettings().catch(() => toast(voiceText.openSettingsHint, 'warning'));
  }

  return (
    <>
      {phase === 'holding' ? <RecordingPill release={voice.release} durationMs={status.durationMillis} metering={status.metering} /> : null}
      <PressableScale
        delayLongPress={400}
        onLongPress={() => start()}
        onPress={starting ? discard : () => start(true)}
        // Press-out also fires when a scroll takes over or the finger slides away.
        onPressOut={event => release(event.nativeEvent.touches.length !== 0)}
        onTouchCancel={() => release(true)}
        disabled={disabled || phase === 'stopping'}
        depth={0.94}
        accessibilityRole="button"
        accessibilityLabel={starting ? voiceText.cancel : recording ? voice.title : voice.label}
        accessibilityHint={starting ? voiceText.stopWaiting : voiceText.holdHint(voice.release)}
        style={[styles.button, purpose === 'issue' && styles.issue, recording && styles.buttonOn, disabled && styles.disabled]}
        testID="talk"
      >
        <Icon name={starting ? 'close' : recording ? 'stop' : 'microphone-outline'} size={26} tint={recording ? color.text.inverse : color.text.primary} />
        <Text variant="footnote" style={[styles.label, recording && styles.labelOn]} chrome numberOfLines={1}>
          {recording ? voice.short : starting ? commonText.cancel : phase === 'stopping' ? voiceText.stopping : label}
        </Text>
      </PressableScale>
      {phase === 'handsFree' || ready ? (
        <Sheet visible onClose={discard} title={ready ? voiceText.limit : voice.title}>
          <Text variant="display" align="center" style={styles.tabular}>{clock(ready ? readyMs : status.durationMillis)}</Text>
          <Button label={voice.action} onPress={send} block size="large" />
          <Button label={jobText.discardRecording} onPress={discard} block variant="quiet" />
        </Sheet>
      ) : null}
      {phase === 'blocked' ? (
        <Sheet visible onClose={discard} title={voiceText.blocked} subtitle={voiceText.blockedHint}>
          <Button label={voiceText.openSettings} onPress={openSettings} block />
          <Button label={voiceText.continueWithout} variant="quiet" onPress={discard} block />
        </Sheet>
      ) : null}
    </>
  );
}

function RecordingPill({ release, durationMs, metering }: { release: string; durationMs: number; metering?: number }) {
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
    >
      <Animated.View style={[styles.dot, dot]} />
      <Text variant="headline" tone="inverse" style={styles.tabular} chrome>
        {clock(durationMs)}
      </Text>
      <View style={styles.level}>
        <View style={[styles.levelFill, { width: `${Math.round(level * 100)}%` }]} />
      </View>
      <Text variant="footnote" tone="inverse" chrome style={styles.instruction}>
        {remaining < 10_000 ? voiceText.timeLeft(Math.ceil(remaining / 1000)) : voiceText.releaseHint(release)}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  button: {
    flex: 1,
    minWidth: 48,
    minHeight: 55,
    paddingHorizontal: space.sm,
    borderRadius: radius.button,
    backgroundColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  issue: { flex: 0, flexDirection: 'row', gap: space.sm, backgroundColor: color.bg.surface },
  buttonOn: { backgroundColor: color.danger.solid },
  disabled: { opacity: 0.45 },
  label: { color: color.text.primary },
  labelOn: { color: color.text.inverse },
  pill: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: '100%',
    marginBottom: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: color.offline.bg,
    borderRadius: radius.pill,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  dot: { width: 12, height: 12, borderRadius: 6, backgroundColor: '#FF5C4D' },
  tabular: { fontVariant: ['tabular-nums'] },
  instruction: { flexShrink: 1, minWidth: 0, textAlign: 'right' },
  level: { flex: 1, minWidth: 16, height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.2)', overflow: 'hidden' },
  levelFill: { height: '100%', borderRadius: 3, backgroundColor: '#FFFFFF' },
});
