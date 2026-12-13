import { router, useLocalSearchParams } from 'expo-router';

import { recordUnavailable } from '@/api/errors';
import { RecordUnavailable } from '@/features/RecordUnavailable';
import { useAsset, useJob, useLibraryPrefetch } from '@/features/jobs/queries';
import { LibraryContent } from '@/features/library/LibraryContent';
import { Button, EmptyState, Loading, Screen } from '@/ui';
import { equipmentName } from '@/ui/format';

export default function Manual() {
  const { id, jobId } = useLocalSearchParams<{ id: string; jobId?: string }>();
  const job = useJob(jobId);
  const unit = useAsset(jobId ? undefined : id);
  const source = jobId ? job : unit;
  const asset = jobId ? job.data?.asset : unit.data;
  const [download] = useLibraryPrefetch([asset?.id === id && !recordUnavailable(source.error) ? asset : null]);
  if (source.isPending && !source.data) return <Loading label="Loading manual" />;
  if (!source.data || recordUnavailable(source.error)) {
    return <RecordUnavailable title="Manual not available" error={source.error} retry={() => void source.refetch()} />;
  }
  if (asset?.id !== id || !asset.has_manuals || !asset.equipment_model_id) {
    return <RecordUnavailable title="Manual not available" message="Check the unit details for a matching manual." jobId={jobId} />;
  }
  if (download?.data === 'changed') {
    return (
      <Screen topInset={false}>
        <EmptyState icon="book-search-outline" title="Check this unit"
          message="The downloaded manual did not match the saved model. Reconnect and refresh the unit before using its instructions." />
        <Button label="Check unit again" loading={source.isFetching || download.isFetching}
          onPress={() => { void source.refetch(); void download.refetch(); }} />
        <Button label="Back to Day" variant="quiet" onPress={() => router.dismissTo('/(tabs)')} />
      </Screen>
    );
  }
  const model = { id: asset.equipment_model_id, label: equipmentName(asset) || 'Unit manual' };
  return <LibraryContent key={model.id} fixedModel={model} download={download} />;
}
