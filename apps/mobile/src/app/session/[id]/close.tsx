import { Redirect, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { uuidv7 } from '@/api/ids';
import type { FixRecordInput, JobDetail } from '@/api/schemas';
import { ReportUnit } from '@/features/fix/ReportUnit';
import { EarlierRepair } from '@/features/fix/EarlierRepair';
import { CloseOut } from '@/features/fix/CloseOut';
import { lastRepairReading } from '@/features/fix/RepairEvidence';
import { emptyFix, fixFromAcceptedCause } from '@/features/fix/fixForm';
import { reportCorrection } from '@/features/jobs/jobView';
import { queuedEvents } from '@/features/session/events';
import { deriveSession, type SessionView } from '@/features/session/model';
import { useVisitScreen } from '@/features/session/useVisitScreen';
import { commonText, repairText, visitText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { Banner, color, Icon, Loading, space, Text } from '@/ui';
import { equipmentName } from '@/ui/format';

export default function CloseSession() {
  const { id, manual: manualParam, priorJob } = useLocalSearchParams<{ id: string; manual?: string; priorJob?: string }>();
  const [submitting, setSubmitting] = useState(false);
  const { session, rows, job, blocked } = useVisitScreen(id, submitting ? 'receipt' : 'close');
  if (blocked || !session.data || !job.data) return blocked ?? <Loading label={visitText.loading} />;
  if (priorJob !== undefined) {
    return <EarlierRepair key={JSON.stringify([id, priorJob, job.data.asset_id])} job={job.data} jobId={priorJob} visitId={id} />;
  }
  const correction = !submitting ? reportCorrection(job.data, rows) : null;
  if (correction) return <Redirect href={correction} />;
  const { events, status } = session.data;
  const view = deriveSession([...events, ...queuedEvents(rows, id, events)], status);
  return <ReviewSession key={JSON.stringify([id, manualParam])} id={id} view={view} job={job.data} manualEntry={manualParam === '1'}
    setSubmitting={setSubmitting} />;
}

function ReviewSession({ id, view, job, manualEntry, setSubmitting }: {
  id: string; view: SessionView; job: JobDetail; manualEntry: boolean;
  setSubmitting: (value: boolean) => void;
}) {
  const { engine } = useData();
  const proposal = manualEntry ? null : view.conclusion?.cardSeq ?? null;
  const evidence = lastRepairReading(view);
  const accepted = !manualEntry && view.accepted;
  const unitRefrigerant = job.asset?.refrigerant ?? null;
  const unitName = equipmentName(job.asset);

  const initial = accepted && view.conclusion
    ? fixFromAcceptedCause(view.conclusion, unitRefrigerant)
    : emptyFix(unitRefrigerant);

  async function submit(fix: FixRecordInput) {
    const mutation = uuidv7();
    setSubmitting(true);
    // A refusal also has a saved receipt. Only a failed local write
    // returns to the editor while the queue refreshes.
    return engine.submit({
      id: mutation,
      resourceId: id,
      method: 'POST',
      path: `/v1/sessions/${id}/close`,
      idempotencyKey: mutation,
      body: { fix_record: fix },
    }).catch((error: unknown) => {
      setSubmitting(false);
      throw error;
    });
  }

  return (
    <CloseOut
      followUpJobId={job.assigned_to ? job.id : undefined}
      context={{ kind: 'session', id, assetId: job.asset_id ?? null, proposal,
        technicianStopped: view.card?.technician_stopped,
        evidence: evidence && JSON.stringify([evidence.card.seq, evidence.quantity.value, evidence.quantity.unit]) }}
      initial={initial}
      suggestedParts={accepted ? view.conclusion?.parts : undefined}
      symptom="hidden"
      unitName={unitName}
      serial={job.asset?.serial}
      defaultSymptom={view.symptom?.trim() || job.reported_fault}
      siteName={job.asset?.site_name}
      externalRef={job.external_ref}
      evidence={evidence}
      accepted={accepted}
      submitLabel={repairText.closeSaveReport}
      onSubmit={submit}
      intro={
        <View style={styles.intro}>
          <View style={styles.unit}>
            <Icon name="office-building-outline" size={25} tint={color.action.primary} />
            <View style={styles.flex}>
              <Text variant="title3">{job.asset?.site_name || unitName || commonText.thisJob}</Text>
              <ReportUnit name={job.asset?.site_name ? unitName : null} serial={job.asset?.serial} order={job.external_ref} />
            </View>
          </View>
          {accepted ? (
            <Banner tone="info" title={repairText.fromConclusion}>
              {repairText.checkWork}
            </Banner>
          ) : null}
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  intro: { gap: space.md },
  unit: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  flex: { flex: 1 },
});
