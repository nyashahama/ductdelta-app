import { recordUnavailable } from '@/api/errors';
import type { FixRecord } from '@/api/schemas';
import { useJob } from '@/features/jobs/queries';
import { EarlierVisitLogs } from '@/features/session/EarlierVisitLogs';

import { EarlierReports } from './EarlierReports';

export function ReportVisitLogs({ report, userId, permitted }: {
  report: Pick<FixRecord, 'id' | 'job_id' | 'asset_id' | 'confirmed_at' | 'confirmed_by'>;
  userId: string;
  permitted?: boolean;
}) {
  // A past repair may be visible to someone who cannot open the job.
  const eligible = permitted ?? (report.confirmed_by === userId);
  const { data: job, error } = useJob(eligible ? report.job_id : undefined);
  if (!eligible || recordUnavailable(error) || !job || job.id !== report.job_id ||
      job.assigned_to !== userId || job.asset_id !== report.asset_id ||
      (job.fix_record_id !== report.id && !job.fix_record_ids?.includes(report.id))) return null;
  return <>
    <EarlierReports job={job} fromReport={report.id} saved={!!job._offline} />
    <EarlierVisitLogs job={job} through={report.confirmed_at} />
  </>;
}
