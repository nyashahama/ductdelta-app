import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import type { JobDetail } from '@/api/schemas';
import { useSavedUnitLinks } from '@/features/jobs/queries';
import { repairText } from '@/messages';
import { useOnline } from '@/offline/network';
import { Icon, ListRow } from '@/ui';

type Props = { job: JobDetail; fromReport?: string; saved?: boolean };

/** The server lists confirmed reports newest first. A reopened job keeps its
 * last report ID even though that report no longer describes the current work. */
export function EarlierReports({ job, fromReport, saved }: Props) {
  const unit = job.asset_id;
  const latest = job.fix_record_id;
  if (!unit || !latest || !job.assigned_to || (job.asset && job.asset.id !== unit)) return null;
  const ids = job.fix_record_ids ?? [latest];
  if (ids[0] !== latest || ids.some(id => !id) || new Set(ids).size !== ids.length) return null;

  let start = job.status === 'closed' ? 1 : 0;
  if (fromReport) {
    const position = ids.indexOf(fromReport);
    if (position < 0) return null;
    start = position + 1;
  }
  if (start >= ids.length) return null;
  return (
    <ReportChoices jobId={job.id} unit={unit} ids={ids.slice(start)} total={ids.length}
      saved={saved} fromReport={!!fromReport} />
  );
}

function ReportChoices({ jobId, unit, ids, total, saved, fromReport }: {
  jobId: string; unit: string; ids: string[]; total: number; saved?: boolean; fromReport: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const online = useOnline();
  const offline = !online || !!saved;
  const links = useSavedUnitLinks(unit, offline);
  const count = ids.length;
  const multiple = count > 1;
  function open(id: string) {
    router.push({
      pathname: '/fix/[id]',
      params: { id, earlierJob: jobId, earlierUnit: unit, ...(fromReport ? { fromReport: 'true' } : {}) },
    });
  }
  return (
    <View>
      {multiple ? (
        <ListRow icon="history" title={repairText.earlierReports} subtitle={repairText.reportCount(count)}
          accessibilityLabel={`${repairText.earlierReports}, ${count}`} expanded={expanded}
          onPress={() => setExpanded(!expanded)}
          trailing={<Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={22} />} />
      ) : null}
      {!multiple || expanded ? ids.map((id, index) => {
        const number = repairText.reportNumber(count - index, total);
        const available = !offline || (!links.error && links.data?.jobs.has(jobId) && links.data.reports.get(id) === jobId);
        const title = multiple ? number : repairText.earlierReport;
        const detail = total === 1 ? repairText.beforeReopened : repairText.reportOnJob(number);
        return (
          <ListRow key={id} icon="file-document-outline" title={title}
            subtitle={available ? (multiple ? null : detail) : repairText.reconnectReport}
            accessibilityLabel={multiple ? title : `${title}, ${detail}`}
            onPress={available ? () => open(id) : undefined} />
        );
      }) : null}
    </View>
  );
}
