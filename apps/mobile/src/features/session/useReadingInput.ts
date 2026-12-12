import { usePreventRemove } from 'expo-router';
import { useEffect, useState } from 'react';

import type { StoredStepCard, Unit } from '@/api/schemas';

import type { ReadingDraft } from './readingDraftStore';

type Step = Pick<StoredStepCard, 'kind' | 'seq' | 'step_number' | 'title' | 'expected'>;
type Write = { draft: ReadingDraft; status: 'saving' | 'saved' | 'failed' };
type Exit = { draft: ReadingDraft; repeat: () => void };

/** Keep the digits on screen until this exact edit reaches SQLite or the
 * technician chooses to leave it behind. A retry never records a result. */
export function useReadingInput(card: Step | null, save: (draft: ReadingDraft) => Promise<boolean>, active: boolean) {
  const [last, setLast] = useState<Write | null>(null);
  const [exit, setExit] = useState<Exit | null>(null);
  const current = card?.kind === 'test' && last?.draft.cardSeq === card.seq ? last : null;
  const status = current?.status;
  const leaving = active && current && exit?.draft === current.draft ? exit : null;

  usePreventRemove(active && (status === 'saving' || status === 'failed'), ({ repeat }) => {
    if (current) setExit({ draft: current.draft, repeat });
  });
  useEffect(() => {
    if (leaving && status === 'saved') leaving.repeat();
  }, [leaving, status]);

  function write(draft: ReadingDraft) {
    const attempt: Write = { draft, status: 'saving' };
    setExit(null);
    setLast(attempt);
    void save(draft).catch(() => false).then(saved => {
      setLast(latest => latest === attempt ? { draft, status: saved ? 'saved' : 'failed' } : latest);
    });
  }

  function change(text: string, unit: Unit) {
    if (card?.kind !== 'test') return;
    write({ cardSeq: card.seq, text, unit, expected: card.expected, cardTitle: card.title, stepNumber: card.step_number });
  }

  function discard() {
    if (!leaving || status !== 'failed') return;
    setLast(null);
    setExit(null);
    leaving.repeat();
  }

  return {
    draft: status === 'saved' ? undefined : current?.draft,
    change,
    retry: active && current && status === 'failed' ? () => write(current.draft) : undefined,
    leaving: leaving && status !== 'saved' ? status : null,
    keep: () => setExit(null),
    discard,
  };
}
