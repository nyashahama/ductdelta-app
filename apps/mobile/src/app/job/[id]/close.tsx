import { Redirect, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { uuidv7 } from '@/api/ids';
import type { FixRecordInput } from '@/api/schemas';
import { CloseOut } from '@/features/fix/CloseOut';
import { emptyFix } from '@/features/fix/fixForm';
import { jobRepairContext } from '@/features/fix/repairDraftStore';
import { reportCorrection } from '@/features/jobs/jobView';
import { useJobScreen } from '@/features/jobs/useJobScreen';
import { EarlierSafetyReport } from '@/features/session/EarlierVisitLogs';
import { commonText, jobText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { equipmentName } from '@/ui/format';

/** UC18: close a job with a fix record and no diagnosis, online or off. */
export default function CloseJob() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { engine } = useData();
  const [submitting, setSubmitting] = useState(false);
  const { view, blocked, rows } = useJobScreen(id, submitting ? undefined : 'close');
  if (!view) return blocked;
  const correction = !submitting && !view.pendingAsset ? reportCorrection(view.job, rows) : null;
  if (correction) return <Redirect href={correction} />;
  const { job } = view;
  const asset = view.pendingAsset ?? job.asset;
  const context = jobRepairContext(job, asset?.id ?? job.asset_id ?? null);

  async function submit(fix: FixRecordInput) {
    const mutation = uuidv7();
    setSubmitting(true);
    // A refusal also has a saved receipt. Only a failed local write
    // returns to the editor while the queue refreshes.
    return engine.submit({
      id: mutation,
      resourceId: job.id,
      method: 'POST',
      path: `/v1/jobs/${job.id}/close`,
      idempotencyKey: mutation,
      body: { expected_asset_id: context.assetId, expected_fix_count: context.fixCount, fix_record: fix },
    }).catch((error: unknown) => {
      setSubmitting(false);
      throw error;
    });
  }

  return (
    <CloseOut
      intro={<EarlierSafetyReport job={job} />}
      followUpJobId={job.assigned_to && !view.local && !view.pendingAsset ? job.id : undefined}
      context={context}
      initial={emptyFix(asset?.refrigerant ?? null)}
      symptom={job.reported_fault ? 'optional' : 'required'}
      symptomHint={job.reported_fault ? jobText.optionalSymptom(job.reported_fault) : undefined}
      unitName={equipmentName(asset)}
      serial={asset?.serial}
      defaultSymptom={job.reported_fault}
      siteName={asset?.site_name}
      externalRef={job.external_ref}
      accepted={false}
      submitLabel={commonText.closeJob}
      onSubmit={submit}
    />
  );
}
