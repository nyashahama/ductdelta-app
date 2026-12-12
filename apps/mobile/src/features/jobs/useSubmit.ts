import { useCallback } from 'react';

import { useData } from '@/offline/DataProvider';
import type { Submission } from '@/offline/outbox';
import type { MutationOutcome } from '@/offline/sync';
import { useToast } from '@/ui';

/**
 * Saves a change to the outbox and sends it. Tells the person, in one line,
 * when it will go later instead of now.
 */
export function useSubmit() {
  const { engine } = useData();
  const toast = useToast();
  return useCallback(
    async (input: Submission, queuedMessage = 'Saved on this phone. Waiting to send.', waitFor: 'server' | 'local' = 'server'): Promise<MutationOutcome> => {
      const outcome = await engine.submit(input, waitFor);
      if (outcome.state === 'queued' && outcome.reason !== 'sending') {
        toast(queuedMessage, 'warning');
      }
      return outcome;
    },
    [engine, toast],
  );
}
