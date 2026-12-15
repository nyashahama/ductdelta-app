import { File } from 'expo-file-system';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { transcribeSymptom } from '@/api/endpoints';
import { ApiError, describeError, retryableRead } from '@/api/errors';
import { useApi } from '@/auth/session';
import { uploadNow } from '@/features/capture/photo';
import { TalkButton, type VoiceClip } from '@/features/session/TalkButton';
import { assetText, commonText, jobText } from '@/messages';
import { deleteFiles } from '@/offline/files';
import { Banner, Button, Loading, Sheet, Text, TextField } from '@/ui';

type Props = {
  job: string;
  unit: string;
  issue: string;
  visitStarted: boolean;
  onReviewUnit: (unit: string | null) => void;
  disabled: boolean;
  onUse: (text: string, key: string) => void;
  onConflict: () => void;
};

type Take = { uri: string; key?: string; request?: AbortController };
type Review =
  | { step: 'waiting' }
  | { step: 'failed'; message: string; retry: boolean }
  | { step: 'review'; key: string; text: string; uncertain: boolean };

function release(take: Take | null) {
  if (!take) return;
  take.request?.abort();
  deleteFiles([take.uri]);
}

/** A recording stays separate from the job until the technician checks it. */
export function VoiceIssue({ job, unit, issue, visitStarted, disabled, onReviewUnit, onUse, onConflict }: Props) {
  const api = useApi();
  const current = useRef<Take | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  useEffect(() => () => {
    release(current.current);
    onReviewUnit(null);
  }, [onReviewUnit]);

  function discard() {
    release(current.current);
    current.current = null;
    onReviewUnit(null);
    setReview(null);
  }

  async function transcribe(take: Take | null) {
    if (!take || take.request) return;
    const controller = new AbortController();
    const { signal } = controller;
    take.request = controller;
    setReview({ step: 'waiting' });
    try {
      take.key ??= await uploadNow(api, {
        kind: 'audio', contentType: 'audio/mp4', localUri: take.uri, bytes: new File(take.uri).size,
      }, signal);
      if (signal.aborted) return;
      const result = await transcribeSymptom(api, job, unit, take.key, signal);
      if (!signal.aborted) setReview({ step: 'review', key: take.key, text: result.text, uncertain: result.confidence < 0.8 });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 409) {
        discard();
        onConflict();
        return;
      }
      const message = error instanceof ApiError && error.status === 503
        ? jobText.transcriptUnavailable : describeError(error);
      setReview({ step: 'failed', message, retry: retryableRead(error) });
    } finally {
      take.request = undefined;
    }
  }

  function recorded(clip: VoiceClip) {
    onReviewUnit(unit);
    current.current = { uri: clip.uri };
    void transcribe(current.current);
  }

  const text = review?.step === 'review' ? review.text.trim() : '';
  const combined = [issue.trim(), text].filter(Boolean).join('\n');
  const tooLong = combined.length > 4000;
  return (
    <View>
      <TalkButton purpose="issue" label={jobText.describeVoice} disabled={disabled || !!review} onRecorded={recorded} />
      {review && (
        <Sheet visible title={jobText.checkTranscript} onClose={discard}>
          {review.step === 'waiting' && <Loading label={jobText.transcribing} />}
          {review.step === 'failed' && (
            <>
              <Banner tone="danger">{review.message}</Banner>
              {review.retry && <Button label={commonText.tryAgain} disabled={disabled} onPress={() => void transcribe(current.current)} block />}
            </>
          )}
          {review.step === 'review' && (
            <>
              <TextField label={jobText.heard} multiline value={review.text} maxLength={4000}
                flag={review.uncertain ? assetText.checkField : null} onChangeText={value => setReview({ ...review, text: value })} />
              <Text variant="callout" tone="secondary">
                {tooLong ? jobText.shorten : visitStarted ? jobText.confirmedWords : jobText.attached}
              </Text>
              <Button label={issue.trim() ? jobText.addIssue : jobText.useTranscript} disabled={!text || tooLong}
                onPress={() => { onUse(combined, review.key); discard(); }} size="large" block />
              {!!issue.trim() && <Button label={jobText.replaceIssue} variant="ghost" disabled={!text || text.length > 4000}
                onPress={() => { onUse(text, review.key); discard(); }} block />}
            </>
          )}
          <Button label={jobText.discardRecording} variant="quiet" onPress={discard} block />
        </Sheet>
      )}
    </View>
  );
}
