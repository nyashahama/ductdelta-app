import { useSiteDrafts } from '@/features/assets/siteDraft';
import { parseBody, type OutboxRow } from '@/offline/outbox';
import { useWorkTime } from '@/ui/useWorkTime';
import { distinctVisitTimes } from '@/ui/workTime';

import { describeMutation, type MutationLabel } from './describeMutation';

export type DisplayChange = {
  row: OutboxRow;
  label: MutationLabel;
  site?: string;
  savedAt?: string;
};

export function isNewJob(row: OutboxRow) {
  return row.method === 'POST' && row.path === '/v1/jobs';
}

/** Only expand the save time when two summaries in the same list look alike.
 * Queue order, not the current review order, breaks a tie on the phone clock. */
export function useDisplayChanges(rows: OutboxRow[]): DisplayChange[] {
  const { dateTime } = useWorkTime();
  const sites = useSiteDrafts(rows.some(isNewJob));
  const counts = new Map<string, number>();
  const changes = rows.map(row => {
    const label = describeMutation(row);
    // A site stays local until the technician links the unit. Never attach
    // it to a different job, or copy its address into a queue summary.
    const site = isNewJob(row) && !sites.isError && row.resource_id && parseBody(row).id === row.resource_id
      ? sites.data?.[row.resource_id]?.name : undefined;
    const group = JSON.stringify([label.title, site?.toLowerCase(), label.detail?.replace(/\s+/g, ' ').toLowerCase()]);
    counts.set(group, (counts.get(group) ?? 0) + 1);
    return { row, label, site, group };
  });
  const times = distinctVisitTimes(changes.flatMap(({ row, group }) =>
    counts.get(group) === 1 ? [] : [{ id: row.id, at: row.created_at, sequence: row.seq, group }]
  ), dateTime);
  return changes.map(({ row, label, site }) => ({ row, label, site, savedAt: times.get(row.id) }));
}
