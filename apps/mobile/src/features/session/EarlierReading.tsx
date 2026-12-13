import { useRef, useState } from 'react';

import { commonText, draftText, readingText, visitText } from '@/messages';
import { Banner, Button, EmptyState, Loading, Screen, Sheet, Text } from '@/ui';
import { TopBar } from '@/ui/TopBar';

import type { StepRecord } from './model';
import type { SavedReadingDraft } from './readingDraftStore';
import { responseText } from './StepHistory';
import { unitLabel } from './units';

/** Keep the next question out of reach until the selected reading opens
 * or the technician chooses to continue with the visit. */
export function ReadingLookup({ step, status, retry, onClose }: {
  step?: StepRecord;
  status: 'pending' | 'error' | 'success';
  retry: () => void;
  onClose: () => void;
}) {
  const failed = status === 'error';
  return <>
    <TopBar title={readingText.savedReading} />
    <Screen topInset={false}>
      {step && <Text align="center" variant="subhead" tone="secondary">{visitText.stepTitle(step.card.step_number, step.card.title)}</Text>}
      {status === 'pending' ? <Loading label={readingText.openSaved} /> : (
        <EmptyState compact icon="gauge" title={failed ? draftText.openFailed : draftText.unavailable}
          message={failed ? readingText.cannotRead
            : readingText.notFound} />
      )}
      {failed && <Button label={commonText.checkAgain} block icon="refresh" onPress={retry} />}
      <Button label={commonText.viewVisit} block variant={status === 'success' ? 'primary' : 'quiet'} onPress={onClose} />
    </Screen>
  </>;
}

type Props = {
  step: StepRecord;
  draft: SavedReadingDraft;
  onClose: () => void;
  discard: (reviewed: SavedReadingDraft) => Promise<boolean>;
};

/** A result from a different phone does not authorise submitting or
 * silently removing a draft from an earlier step. */
export function EarlierReading({ step, draft, onClose, discard }: Props) {
  const [confirm, setConfirm] = useState(false);
  const deleting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const response = step.correctedBy ?? step.response;

  function back() {
    if (deleting.current) return;
    if (confirm) setConfirm(false);
    else onClose();
  }

  async function remove() {
    if (deleting.current) return;
    deleting.current = true;
    setBusy(true);
    setError(null);
    try {
      if (await discard(draft)) onClose();
      else setError(draftText.changedReading);
    } catch {
      setError(draftText.removeFailed);
    } finally {
      deleting.current = false;
      setBusy(false);
    }
  }

  return (
    <Sheet visible onClose={back} title={confirm ? draftText.discardQuestion : readingText.earlier}
      subtitle={visitText.stepTitle(step.card.step_number, step.card.title)} testID="previous-reading-draft"
      footer={
        <>
          {!confirm && <Button block label={draftText.discard} variant="quiet" onPress={() => setConfirm(true)} />}
          <Button block label={draftText.keep} onPress={back} disabled={busy} />
          {confirm && <Button block label={draftText.delete} variant="danger" loading={busy} onPress={() => void remove()} />}
        </>
      }>
      <Text variant="headline">{readingText.draftOnPhone(draft.text, unitLabel(draft.unit))}</Text>
      {response && <Text>{readingText.recorded(responseText(response))}</Text>}
      <Text tone="secondary">{confirm ? readingText.deleteOnly
        : readingText.visitMoved}</Text>
      {error && <Banner tone="danger">{error}</Banner>}
    </Sheet>
  );
}
