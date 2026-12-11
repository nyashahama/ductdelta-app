import { useCallback } from 'react';

import { useData } from '@/offline/DataProvider';
import type { MutationInput } from '@/offline/outbox';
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
    async (input: MutationInput, queuedMessage = 'Saved on this phone. It will send when you are back online.'): Promise<MutationOutcome> => {
      const outcome = await engine.submit(input);
      if (outcome.state === 'queued') {
        toast(queuedMessage, 'warning');
      }
      return outcome;
    },
    [engine, toast],
  );
}
