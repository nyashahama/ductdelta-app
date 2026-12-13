import type { OutboxRow } from '@/offline/outbox';
import { distinctVisitTimes, type workTime } from '@/ui/workTime';

import { describeMutation, type MutationLabel } from './describeMutation';

export type DisplayChange = {
  row: OutboxRow;
  label: MutationLabel;
  savedAt?: string;
};

/** Only expand the save time when two summaries in the same list look alike.
 * Queue order, not the current review order, breaks a tie on the phone clock. */
export function displayChanges(rows: OutboxRow[], dateTime: ReturnType<typeof workTime>['dateTime']): DisplayChange[] {
  const counts = new Map<string, number>();
  const changes = rows.map(row => {
    const label = describeMutation(row);
    const group = JSON.stringify([label.title, label.detail?.replace(/\s+/g, ' ').toLowerCase()]);
    counts.set(group, (counts.get(group) ?? 0) + 1);
    return { row, label, group };
  });
  const times = distinctVisitTimes(changes.flatMap(({ row, group }) =>
    counts.get(group) === 1 ? [] : [{ id: row.id, at: row.created_at, sequence: row.seq, group }]
  ), dateTime);
  return changes.map(({ row, label }) => ({ row, label, savedAt: times.get(row.id) }));
}
