import { useRef } from 'react';
import type { ScrollViewInstance } from 'react-native';

import type { Session } from '@/api/schemas';
import type { CapturedPhoto } from '@/features/capture/photo';
import { useSessionQuery } from '@/features/session/useSessionLive';
import { commonText, jobText } from '@/messages';
import { Banner, Button, Loading, Screen, SectionHeader, Text } from '@/ui';

import { FaultPhotos } from './FaultPhotos';

type Props = {
  session: Session;
  text: string;
  photos: CapturedPhoto[];
  sent?: ReadonlyMap<CapturedPhoto, string>;
  audioKey: string | null;
  voiceRefused: boolean;
  busy: boolean;
  failed: boolean;
  add: (note: string, pending: CapturedPhoto[]) => void;
  open: () => void;
  leave: () => void;
};

/** A resumed diagnosis keeps its original symptom, including after a lost reply. */
export function IssueReview({ session, text, photos, sent, audioKey, voiceRefused, busy, failed, add, open, leave }: Props) {
  const scroll = useRef<ScrollViewInstance>(null);
  const { data, isFetching, refetch } = useSessionQuery(session.id);
  const visit = data?.id === session.id && data.job_id === session.job_id ? data : null;
  const symptom = visit?.events.find(event => event.kind === 'symptom')?.payload;
  const saved = symptom?.text;
  const recorded = new Set(Array.isArray(symptom?.photo_keys) ? symptom.photo_keys : []);
  const pending = photos.filter(photo => !recorded.has(sent?.get(photo)));
  const audio = audioKey && audioKey !== symptom?.audio_key;
  const known = typeof saved === 'string' && !!saved.trim();
  const active = session.status === 'active' && (!visit || visit.status === 'active');
  const note = known && saved.trim() !== text ? text : '';
  const canAdd = active && known && (!!note || pending.length > 0);
  const recordedAll = known && !note && !pending.length && !audio;

  return (
    <Screen topInset={false} scrollProps={{ ref: scroll }} testID="review-start"
      footer={canAdd
        ? <Button label={jobText.addToLog} block size="large" loading={busy} onPress={() => add(note, pending)} />
        : <Button label={recordedAll ? commonText.openVisit : jobText.openWithoutAdding} block size="large"
            disabled={busy} onPress={recordedAll ? open : leave} />}
      secondaryAction={canAdd && <Button label={jobText.openWithoutAdding} block variant="quiet" disabled={busy} onPress={leave} />}>
      <Text variant="title2" accessibilityRole="header">{jobText.alreadyStarted}</Text>
      {voiceRefused && <Banner tone="unverified">{jobText.recordingNotAdded}</Banner>}
      {failed && <Banner tone="danger" revealIn={scroll}>{jobText.symptomFailed}</Banner>}
      {known ? (
        <>
          <SectionHeader title={jobText.visitIssue} />
          <Text selectable>{saved}</Text>
        </>
      ) : isFetching ? <Loading label={jobText.loadingLog} /> : (
        <Banner tone="danger" action={<Button label={commonText.tryAgain} variant="quiet" onPress={() => void refetch()} />}>
          {jobText.failedLog}
        </Banner>
      )}
      <SectionHeader title={jobText.onThisPhone} />
      {!!text && <Text selectable>{text}</Text>}
      <FaultPhotos photos={pending} disabled={busy} />
      {!active ? <Banner tone="unverified">{jobText.visitEnded}</Banner> : known ? (
        <Text tone="secondary">{note ? jobText.keepAsNote : pending.length ? jobText.keepPhotos : jobText.alreadyRecorded}</Text>
      ) : null}
      {audio && <Text tone="secondary">{jobText.confirmedWords}</Text>}
    </Screen>
  );
}
