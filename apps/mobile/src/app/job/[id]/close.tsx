import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { uuidv7 } from '@/api/ids';
import type { FixRecordInput } from '@/api/schemas';
import { CloseOut } from '@/features/fix/CloseOut';
import { emptyFix } from '@/features/fix/fixForm';
import { useJobScreen } from '@/features/jobs/useJobScreen';
import { useData } from '@/offline/DataProvider';
import { equipmentName } from '@/ui/format';

/** UC18: close a job with a fix record and no diagnosis, online or off. */
export default function CloseJob() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { engine } = useData();
  const queryClient = useQueryClient();
  const [submitting, setSubmitting] = useState(false);
  const { view, blocked } = useJobScreen(id, submitting ? undefined : 'close');
  if (!view) return blocked;
  const { job } = view;
  const asset = view.pendingAsset ?? job.asset;

  async function submit(fix: FixRecordInput) {
    setSubmitting(true);
    const mutation = uuidv7();
    const outcome = await engine.submit({
      id: mutation,
      resourceId: job.id,
      method: 'POST',
      path: `/v1/jobs/${job.id}/close`,
      idempotencyKey: mutation,
      body: { expected_asset_id: asset?.id ?? job.asset_id, fix_record: fix },
    }).catch((error: unknown) => {
      setSubmitting(false);
      throw error;
    });
    if (outcome.state === 'rejected') {
      setSubmitting(false);
    } else {
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['job', job.id] });
    }
    return outcome;
  }

  return (
    <CloseOut
      context={{ kind: 'job', id: job.id, assetId: asset?.id ?? job.asset_id ?? null, proposal: null, evidence: null }}
      initial={emptyFix(asset?.refrigerant ?? null)}
      symptom={job.reported_fault ? 'optional' : 'required'}
      symptomHint={job.reported_fault ? `Optional. Leave blank to use “${job.reported_fault}”.` : undefined}
      unitName={equipmentName(asset)}
      siteName={asset?.site_name}
      externalRef={job.external_ref}
      accepted={false}
      submitLabel="Close job"
      onSubmit={submit}
    />
  );
}
