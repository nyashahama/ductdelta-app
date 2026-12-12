import { useRef, useState } from 'react';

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
    <TopBar title="Saved reading" />
    <Screen topInset={false}>
      {step && <Text align="center" variant="subhead" tone="secondary">{`Step ${step.card.step_number} · ${step.card.title}`}</Text>}
      {status === 'pending' ? <Loading label="Opening saved reading" /> : (
        <EmptyState compact icon="gauge" title={failed ? 'Couldn’t open the draft' : 'Draft unavailable'}
          message={failed ? 'This phone couldn’t read the saved value. Check again to open it.'
            : 'There’s no draft to open for this step. You can check the visit log for a recorded result.'} />
      )}
      {failed && <Button label="Check again" block icon="refresh" onPress={retry} />}
      <Button label="View visit" block variant={status === 'success' ? 'primary' : 'quiet'} onPress={onClose} />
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
      else setError('The draft changed. Reopen it to check the latest value.');
    } catch {
      setError('Could not remove this draft. Try again.');
    } finally {
      deleting.current = false;
      setBusy(false);
    }
  }

  return (
    <Sheet visible onClose={back} title={confirm ? 'Discard this draft?' : 'Earlier reading'}
      subtitle={`Step ${step.card.step_number} · ${step.card.title}`} testID="previous-reading-draft"
      footer={
        <>
          {!confirm && <Button block label="Discard draft" variant="quiet" onPress={() => setConfirm(true)} />}
          <Button block label="Keep draft" onPress={back} disabled={busy} />
          {confirm && <Button block label="Delete this draft" variant="danger" loading={busy} onPress={() => void remove()} />}
        </>
      }>
      <Text variant="headline">{`Draft on this phone · ${draft.text} ${unitLabel(draft.unit)}`}</Text>
      {response && <Text>{`Recorded · ${responseText(response)}`}</Text>}
      <Text tone="secondary">{confirm ? 'Only the draft on this phone will be deleted. The visit log stays the same.'
        : 'The visit has moved on. This draft won’t send.'}</Text>
      {error && <Banner tone="danger">{error}</Banner>}
    </Sheet>
  );
}
