import { useCallback, useState } from 'react';

import type { StoredStepCard } from '@/api/schemas';

type SheetName = 'differentFinding' | 'correctPad' | 'reading' | 'text' | 'skip' | 'feedback' | 'note' | 'abandon' | 'reject' | 'hypotheses' | 'menu' | 'correct';
type Selection = { name: SheetName; step?: number } | 'resume' | null;
type Camera = 'answer' | 'evidence' | null;

/** An answer belongs to the exact question that opened its editor. Notes
 * belong to the visit. Corrections have their own changed-result review. */
export function useSessionTools(card: Pick<StoredStepCard, 'kind' | 'seq'> | null, resume: boolean, draftSeq?: number) {
  const [selection, select] = useState<Selection>(resume ? 'resume' : null);
  const [answer, setAnswer] = useState<{ step: number; text: string } | null>(null);
  const [cameraFor, openCamera] = useState<number | 'evidence' | null>(null);
  const step = card?.seq;
  const dismiss = useCallback(() => select(null), []);

  function setSheet(name: SheetName | null) {
    if (!name) dismiss();
    else if (name === 'note' || name === 'abandon' || name === 'correct' || name === 'correctPad') select({ name });
    else select({ name, step });
  }

  function changeAnswer(text: string) {
    if (step !== undefined) setAnswer({ step, text });
  }

  function setCamera(mode: Camera) {
    openCamera(mode === 'answer' ? step ?? null : mode);
  }

  let sheet: SheetName | null = null;
  if (selection === 'resume') {
    if (card?.kind === 'test' && draftSeq === step) sheet = 'reading';
  } else if (selection && (selection.step === undefined || selection.step === step)) {
    sheet = selection.name;
  }
  const camera: Camera = cameraFor === 'evidence' ? 'evidence' : cameraFor === step && card?.kind === 'inspect' ? 'answer' : null;
  // An incoming transcript can finish the step while the technician is
  // typing. Retire the editor, but let them review what they wrote.
  const earlierAnswer = selection && selection !== 'resume' && selection.name === 'text' &&
    answer && answer.step === selection.step && answer.step !== step && answer.text.trim() ? answer : null;
  return { sheet, setSheet, dismiss, camera, setCamera, resuming: selection === 'resume', changeAnswer, earlierAnswer };
}
