import { useState } from 'react';
import { View } from 'react-native';

import { recordUnavailable } from '@/api/errors';
import type { EndedDiagnosis, JobDetail } from '@/api/schemas';
import { jobText, statusText, visitText } from '@/messages';
import { useOnline } from '@/offline/network';
import { Banner, Button, Divider, Icon, ListRow, Text } from '@/ui';
import { useWorkTime } from '@/ui/useWorkTime';
import { distinctVisitTimes } from '@/ui/workTime';

import { deriveSession } from './model';
import { useSessionQuery } from './useSessionLive';
import { endReason, visitEvidence } from './visitEvidence';
import { VisitLogContents } from './VisitLogContents';
import { VisitGallery } from './VisitPhoto';

/** Read only the selected visit. Never enter the live session route for a superseded log. */
function EarlierLog({ visit, jobAssetId, time, close }: {
  visit: EndedDiagnosis; jobAssetId?: string | null; time: string; close: () => void;
}) {
  const online = useOnline();
  const query = useSessionQuery(visit.id);
  const log = query.data;
  const unavailable = recordUnavailable(query.error) || (log && (
    log.id !== visit.id || log.job_id !== visit.job_id || log.status !== 'abandoned'
  ));
  const view = !unavailable && log?.events.length ? deriveSession(log.events, log.status) : null;
  return (
    <VisitGallery key={view ? 'ready' : 'unavailable'} sessionId={visit.id}
      log={{ visible: true, onClose: close, subtitle: visitText.ended(time) }}>
      {view && log ? (
        <VisitLogContents view={view} entries={visitEvidence(log.events, view)}
          saved={!online || !!log._offline || query.isError} equipment={log.equipment_at_start} jobAssetId={jobAssetId} />
      ) : unavailable ? (
        <Banner tone="info">{jobText.logUnavailable}</Banner>
      ) : !online ? (
        <Banner tone="info">{jobText.loadLogOnline}</Banner>
      ) : query.isFetching ? (
        <Text tone="secondary" accessibilityLiveRegion="polite">{jobText.loadingLog}</Text>
      ) : (
        <>
          <Banner tone="info">{jobText.failedLog}</Banner>
          <Button label={jobText.retryLog} variant="secondary" onPress={() => void query.refetch()} />
        </>
      )}
    </VisitGallery>
  );
}

/** Keep the most recent flagged visit in reach even after the job changes unit. */
export function EarlierSafetyReport({ job }: { job: JobDetail }) {
  const { dateTime } = useWorkTime();
  const [selected, setSelected] = useState<string>();
  const report = job.ended_diagnoses?.find(log => log.job_id === job.id && log.safety_reported &&
    (log.id !== job.session?.id || job.session.status === 'abandoned'));
  if (!report) return null;
  return <>
    <Banner title={visitText.earlierSafety} tone="safety"
      action={<Button variant="secondary" label={visitText.reviewSafety} onPress={() => setSelected(report.id)} />}>
      {visitText.earlierSafetyAdvice}
    </Banner>
    {selected === report.id && <EarlierLog key={report.id} visit={report} jobAssetId={job.asset_id}
      time={dateTime(report.ended_at, 'second')} close={() => setSelected(undefined)} />}
  </>;
}

export function EarlierVisitLogs({ job, exclude, through }: {
  job: JobDetail; exclude?: string; through?: string;
}) {
  const { dateTime } = useWorkTime();
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<string>();
  const logs = job.ended_diagnoses?.filter(log => log.job_id === job.id && log.id !== exclude &&
    (log.id !== job.session?.id || job.session.status === 'abandoned') &&
    (!through || Date.parse(log.ended_at) <= Date.parse(through)));
  if (!logs?.length) return null;

  const times = distinctVisitTimes(logs.map(log => ({ id: log.id, at: log.ended_at, group: log.reason })), dateTime);
  const multiple = logs.length > 1;
  const current = logs.find(log => log.id === selected);
  return (
    <View>
      {multiple ? (
        <ListRow icon="history" title={visitText.earlierLogs} subtitle={visitText.endedDiagnoses(logs.length)}
          expanded={expanded} onPress={() => setExpanded(!expanded)}
          trailing={<Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={22} />} />
      ) : null}
      {!multiple || expanded ? logs.map(log => {
        const reason = log.safety_reported ? visitText.earlierSafety : endReason(log.reason) || statusText.ended;
        const time = times.get(log.id)!;
        const title = multiple ? reason : visitText.earlierLog;
        const subtitle = multiple ? time : `${reason} · ${time}`;
        return (
          <View key={log.id}>
            {multiple ? <Divider /> : null}
            <ListRow icon={multiple ? 'text-box-outline' : 'history'} title={title} subtitle={subtitle}
              accessibilityLabel={`${title}, ${subtitle}`} onPress={() => setSelected(log.id)} />
          </View>
        );
      }) : null}
      {current ? <EarlierLog key={current.id} visit={current} jobAssetId={job.asset_id}
        time={times.get(current.id)!} close={() => setSelected(undefined)} /> : null}
    </View>
  );
}
