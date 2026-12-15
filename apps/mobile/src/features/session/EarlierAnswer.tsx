import { useRef, useState } from 'react';

import { commonText, visitText } from '@/messages';
import { Banner, Button, Sheet, Text } from '@/ui';

import type { StepRecord } from './model';
import { responseText } from './StepHistory';

type Props = {
  step?: StepRecord;
  text: string;
  onClose: () => void;
  saveNote?: (text: string) => Promise<void>;
};

export function EarlierAnswer({ step, text, onClose, saveNote }: Props) {
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const recorded = step?.correctedBy ?? step?.response;

  async function keep() {
    if (saving.current || !saveNote) return;
    saving.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await saveNote(text.trim());
      onClose();
    } catch {
      setFailed(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <Sheet visible title={visitText.changedCheck} onClose={() => { if (!saving.current) onClose(); }}
      testID="previous-answer" footer={
        <>
          {saveNote && <Button label={visitText.keepNote} block loading={busy} onPress={() => void keep()} />}
          <Button label={commonText.viewVisit} block disabled={busy} variant="quiet" onPress={onClose} />
        </>
      }>
      {failed && <Banner tone="danger">{visitText.saveNoteFailed}</Banner>}
      {step && <Text variant="headline">{visitText.stepTitle(step.card.step_number, step.card.title)}</Text>}
      {recorded && <>
        <Text variant="kicker" tone="secondary">{visitText.savedResult}</Text>
        <Text selectable>{responseText(recorded)}</Text>
      </>}
      <Text variant="subhead" tone="unverified">{visitText.answerNotSent}</Text>
      <Text selectable>{text}</Text>
    </Sheet>
  );
}
