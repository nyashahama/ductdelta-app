import { useEffect, useState } from 'react';

import { useData, useSyncState } from './DataProvider';
import type { OutboxRow } from './outbox';

/** Outbox rows, re-read whenever the sync state changes. */
export function useOutboxRows(): { rows: OutboxRow[]; loaded: boolean } {
  const { outbox } = useData();
  const sync = useSyncState();
  const [state, setState] = useState<{ rows: OutboxRow[]; loaded: boolean }>({ rows: [], loaded: false });
  useEffect(() => {
    let cancelled = false;
    outbox
      .all()
      .then((rows) => {
        if (!cancelled) {
          setState({ rows, loaded: true });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [outbox, sync.pending, sync.needsAttention, sync.phase, sync.lastSyncedAt]);
  return state;
}

export function useOutbox(): OutboxRow[] {
  return useOutboxRows().rows;
}
