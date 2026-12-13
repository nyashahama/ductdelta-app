import { getRecordingPermissionsAsync, RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from 'expo-audio';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { deleteFiles } from '@/offline/files';
import { haptics, useToast } from '@/ui';

const voicePreset = { ...RecordingPresets.HIGH_QUALITY, numberOfChannels: 1, bitRate: 64_000, isMeteringEnabled: true };
const minMs = 700;
// Let the user decide what to do with a full clip before the 120 s native limit.
export const maxSeconds = 118;

export type VoiceClip = { uri: string; durationMs: number };
type Phase = 'idle' | 'starting' | 'holding' | 'handsFree' | 'stopping' | 'ready' | 'blocked';
type Action = 'discard' | 'send' | 'review';

type Take = {
  deliver: (clip: VoiceClip) => void;
  interrupt: () => void;
  asking: boolean;
  preparing: boolean;
  recording: boolean;
  handsFree: boolean;
  discarded: boolean;
  stopping: boolean;
  timer?: ReturnType<typeof setTimeout>;
  clip?: VoiceClip;
};

export function useVoiceRecorder(disabled: boolean, onRecorded: (clip: VoiceClip) => void) {
  const toast = useToast();
  const [readyMs, setReadyMs] = useState(0);
  const [phase, setPhase] = useState<Phase>('idle');
  const current = useRef<Take | null>(null);
  const focused = useRef(true);
  const active = useRef(AppState.currentState !== 'background');
  const recorder = useAudioRecorder(voicePreset, event => {
    const take = current.current;
    if (take?.recording && !take.stopping && (event.hasError || event.isFinished || event.mediaServicesDidReset)) {
      take.interrupt();
    }
  });

  function done(take: Take, next: Phase = 'idle') {
    if (current.current !== take) return;
    current.current = null;
    if (focused.current) setPhase(next);
  }

  const finish = useCallback(async (take: Take, action: Action) => {
    if (action === 'discard') take.discarded = true;
    if (take.stopping) return;
    if (take.recording) {
      take.stopping = true;
      clearTimeout(take.timer);
      if (focused.current) setPhase('stopping');
      let uri: string | null = null;
      try {
        let ms = 0;
        try {
          uri = recorder.uri;
          ms = recorder.getStatus().durationMillis;
        } finally {
          await recorder.stop();
        }
        uri = recorder.uri ?? uri;
        if (uri && ms >= minMs) take.clip = { uri, durationMs: Math.min(ms, 120_000) };
        else if (!take.discarded) toast('Record for at least a second.', 'info');
      } catch {
        if (!take.discarded) toast('Recording interrupted. Please try again.', 'warning');
      } finally {
        take.recording = false;
        await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
        take.stopping = false;
        if (uri && !take.clip) deleteFiles([uri]);
      }
    } else if (!take.clip) {
      // A permission check can stay pending indefinitely. It owns no audio
      // resources, so another take can start without waiting for its reply.
      // During preparation, begin() must release the shared recorder first.
      if (take.discarded && !take.preparing) done(take);
      else if (take.discarded && focused.current) setPhase('stopping');
      return;
    }
    if (take.discarded || !focused.current || !take.clip) {
      if (take.clip) deleteFiles([take.clip.uri]);
      done(take);
    } else if (action === 'review') {
      setReadyMs(take.clip.durationMs);
      setPhase('ready');
    } else {
      done(take);
      haptics.success();
      take.deliver(take.clip);
    }
  }, [recorder, toast]);

  // Permission may resolve after the route lost focus, or the step may change
  // during stop(). Neither case may send audio for the next step.
  const discard = useCallback(() => {
    const take = current.current;
    if (take) void finish(take, 'discard');
    else if (focused.current) setPhase('idle');
  }, [finish]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    if (!current.current) setPhase('idle');
    active.current = AppState.currentState !== 'background';
    const sub = AppState.addEventListener('change', state => {
      active.current = state === 'active';
      // Android opens a temporary activity for the permission prompt.
      // No audio is live yet. Check the app state again when it returns.
      if (!active.current && !current.current?.asking) discard();
    });
    return () => {
      focused.current = false;
      sub.remove();
      discard();
    };
  }, [discard]));

  useEffect(() => {
    if (disabled) discard();
  }, [disabled, discard]);

  async function begin(take: Take) {
    let enabled = false;
    try {
      let permission = await getRecordingPermissionsAsync();
      if (take.discarded) return;
      if (!permission.granted && permission.canAskAgain) {
        take.asking = true;
        // A system prompt can swallow the release of a long press.
        take.handsFree = true;
        permission = await requestRecordingPermissionsAsync();
        take.asking = false;
        if (take.discarded) return;
      }
      if (!permission.granted) {
        if (!permission.canAskAgain) done(take, 'blocked');
        else toast('Allow microphone access to answer by voice.', 'warning');
        return;
      }
      if (!active.current) return;
      take.preparing = true;
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      enabled = true;
      if (take.discarded) return;
      await recorder.prepareToRecordAsync();
      if (take.discarded) {
        const uri = recorder.uri;
        try {
          await recorder.stop();
        } finally {
          if (uri) deleteFiles([uri]);
        }
        return;
      }
      recorder.record({ forDuration: 120 });
      take.preparing = false;
      take.recording = true;
      take.timer = setTimeout(() => void finish(take, 'review'), maxSeconds * 1000);
      setPhase(take.handsFree ? 'handsFree' : 'holding');
      haptics.firm();
    } catch {
      if (!take.discarded) toast('The microphone is not available right now.', 'warning');
    } finally {
      if (!take.recording) {
        if (enabled) await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
        done(take);
      }
    }
  }

  function start(handsFree = false) {
    if (current.current || !focused.current || disabled) return;
    const take: Take = {
      deliver: onRecorded, asking: false, preparing: false, recording: false, discarded: false, stopping: false, handsFree,
      interrupt: () => {
        void finish(take, 'discard');
        toast('Recording interrupted. Try again or type your answer.', 'warning');
      },
    };
    current.current = take;
    setPhase('starting');
    void begin(take);
  }

  function release(cancelled: boolean) {
    const take = current.current;
    if (!take || take.clip || take.handsFree || take.discarded) return;
    // A hold must never turn into hands-free recording after the finger lifts.
    if (!cancelled && !take.recording) toast('Hold until recording starts, or tap to record hands-free.', 'info');
    void finish(take, cancelled || !take.recording ? 'discard' : 'send');
  }

  function send() {
    if (current.current) void finish(current.current, 'send');
  }

  return { recorder, phase, start, release, send, discard, readyMs };
}
