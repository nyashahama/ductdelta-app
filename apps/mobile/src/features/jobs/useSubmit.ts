import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';

import { useData } from '@/offline/DataProvider';
import type { Submission } from '@/offline/outbox';
import type { MutationOutcome, ReplyWait } from '@/offline/sync';

/**
 * Normally return once the phone has saved the change. A screen can also
 * wait for a reply. Leaving it transfers progress and feedback to the queue.
 */
export function useSubmit() {
  const { engine } = useData();
  const focused = useIsFocused();
  const visit = useRef(0);
  useEffect(() => () => { visit.current += 1; }, [focused]);
  return useCallback(
    async (input: Submission, waitFor: ReplyWait = 'local'): Promise<MutationOutcome | null> => {
      const origin = visit.current;
      const current = () => focused && visit.current === origin;
      try {
        const outcome = await engine.submit(input, waitFor);
        return current() ? outcome : null;
      } catch (error) {
        if (!current()) return null;
        throw error;
      }
    },
    [engine, focused],
  );
}
