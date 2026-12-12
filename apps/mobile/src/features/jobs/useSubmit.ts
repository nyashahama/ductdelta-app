import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';

import { useData } from '@/offline/DataProvider';
import type { Submission } from '@/offline/outbox';
import type { MutationOutcome } from '@/offline/sync';

/**
 * Return once the phone has saved the change. Day and the job track the
 * server response. A departed screen no longer owns feedback or navigation.
 */
export function useSubmit() {
  const { engine } = useData();
  const focused = useIsFocused();
  const visit = useRef(0);
  useEffect(() => () => { visit.current += 1; }, [focused]);
  return useCallback(
    async (input: Submission): Promise<MutationOutcome | null> => {
      const origin = visit.current;
      const outcome = await engine.submit(input, 'local');
      if (!focused || visit.current !== origin) return null;
      return outcome;
    },
    [engine, focused],
  );
}
