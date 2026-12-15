import { useEffect, useState } from 'react';

import { useData, useSyncState } from './DataProvider';
import type { OutboxRow } from './outbox';

/** Outbox rows, re-read whenever the sync state changes. */
export function useOutboxRows() {
  const { outbox } = useData();
  const sync = useSyncState();
  // A second offline edit can leave the same (unreadable) counters.
  // Observe each update in that case so new saved rows still appear.
  const unchecked = sync.countsFailed ? sync : null;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ rows: OutboxRow[]; loaded: boolean; failed: boolean }>({ rows: [], loaded: false, failed: false });
  useEffect(() => {
    let cancelled = false;
    outbox
      .all()
      .then((rows) => {
        if (!cancelled) {
          setState({ rows, loaded: true, failed: false });
        }
      })
      .catch(() => {
        if (!cancelled) setState(previous => ({ ...previous, failed: true }));
      });
    return () => {
      cancelled = true;
    };
  }, [outbox, attempt, sync.pending, sync.needsAttention, sync.phase, sync.lastSyncedAt, unchecked]);
  return { ...state, retry: () => setAttempt(n => n + 1) };
}

export function useOutbox(): OutboxRow[] {
  return useOutboxRows().rows;
}
