import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';

import { uuidv7 } from '@/api/ids';
import type { FixRecordInput } from '@/api/schemas';
import { CloseOut } from '@/features/fix/CloseOut';
import { emptyFix } from '@/features/fix/fixForm';
import { jobView } from '@/features/jobs/jobView';
import { useJob } from '@/features/jobs/queries';
import { useData } from '@/offline/DataProvider';
import { useOutboxRows } from '@/offline/useOutbox';
import { Banner, Loading } from '@/ui';
import { equipmentName } from '@/ui/format';

/** UC18: close a job with a fix record and no diagnosis, online or off. */
export default function CloseJob() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { engine } = useData();
  const queryClient = useQueryClient();
  const query = useJob(id);
  const { rows, loaded } = useOutboxRows();
  const view = id && loaded ? jobView(id, query.data, query.error, rows) : null;

  if (!view) {
    return <Loading label="Loading job" />;
  }
  const { job } = view;
  const asset = job.asset ?? view.pendingAsset;

  async function submit(fix: FixRecordInput) {
    const mutation = uuidv7();
    const outcome = await engine.submit({
      id: mutation,
      resourceId: job.id,
      method: 'POST',
      path: `/v1/jobs/${job.id}/close`,
      idempotencyKey: mutation,
      body: { fix_record: fix },
    });
    if (outcome.state !== 'rejected') {
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['job', job.id] });
    }
    return outcome;
  }

  return (
    <CloseOut
      initial={emptyFix(asset?.refrigerant ?? null)}
      symptom={job.reported_fault ? 'optional' : 'required'}
      symptomHint={job.reported_fault ? `Optional. Leave blank to use “${job.reported_fault}”.` : undefined}
      unitName={equipmentName(asset)}
      accepted={false}
      submitLabel="Close job"
      onSubmit={submit}
      intro={
        <Banner tone="info" icon="clipboard-text-outline" title="Close without a diagnosis">
          Record what you found and what you did. This works offline too.
        </Banner>
      }
    />
  );
}
