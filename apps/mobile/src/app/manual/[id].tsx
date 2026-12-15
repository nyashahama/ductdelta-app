import { router, useLocalSearchParams } from 'expo-router';

import { recordUnavailable } from '@/api/errors';
import { RecordUnavailable } from '@/features/RecordUnavailable';
import { useAsset, useJob, useLibraryPrefetch } from '@/features/jobs/queries';
import { LibraryContent } from '@/features/library/LibraryContent';
import { commonText, libraryText, syncText } from '@/messages';
import { Button, EmptyState, Loading, Screen } from '@/ui';
import { equipmentName } from '@/ui/format';

export default function Manual() {
  const { id, jobId } = useLocalSearchParams<{ id: string; jobId?: string }>();
  const job = useJob(jobId);
  const unit = useAsset(jobId ? undefined : id);
  const source = jobId ? job : unit;
  const asset = jobId ? job.data?.asset : unit.data;
  const [download] = useLibraryPrefetch([asset?.id === id && !recordUnavailable(source.error) ? asset : null]);
  if (source.isPending && !source.data) return <Loading label={libraryText.loadingManual} />;
  if (!source.data || recordUnavailable(source.error)) {
    return <RecordUnavailable title={libraryText.unavailable} error={source.error} retry={() => void source.refetch()} />;
  }
  if (asset?.id !== id || !asset.has_manuals || !asset.equipment_model_id) {
    return <RecordUnavailable title={libraryText.unavailable} message={libraryText.checkMatching} jobId={jobId} />;
  }
  if (download?.data === 'changed') {
    return (
      <Screen topInset={false}>
        <EmptyState icon="book-search-outline" title={syncText.matchingUnit}
          message={libraryText.mismatch} />
        <Button label={libraryText.checkAgain} loading={source.isFetching || download.isFetching}
          onPress={() => { void source.refetch(); void download.refetch(); }} />
        <Button label={commonText.backToDay} variant="quiet" onPress={() => router.dismissTo('/(tabs)')} />
      </Screen>
    );
  }
  const model = { id: asset.equipment_model_id, label: equipmentName(asset) || libraryText.unitManual };
  return <LibraryContent key={model.id} fixedModel={model} download={download} />;
}
