import { useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';

import { useJobDetails, useJobs } from '@/features/jobs/queries';
import { LibraryContent } from '@/features/library/LibraryContent';

export default function Library() {
  const { saved } = useLocalSearchParams<{ saved?: string }>();
  const jobs = useJobs('me');
  const activeIds = (jobs.data?.items ?? []).filter((job) => job.status === 'in_progress').map((job) => job.id);
  const openIds = (jobs.data?.items ?? []).filter((job) => job.status === 'open').map((job) => job.id);
  const details = useJobDetails([...activeIds, ...openIds].slice(0, 25));
  const todaysModels = useMemo(() => {
    const seen = new Map<string, string>();
    for (const detail of details) {
      const asset = detail.data?.asset;
      if (asset?.equipment_model_id && !seen.has(asset.equipment_model_id)) {
        seen.set(asset.equipment_model_id, asset.equipment_model
          ? `${asset.equipment_model.manufacturer} ${asset.equipment_model.family}`
          : `${asset.manufacturer_text} ${asset.model_text}`);
      }
    }
    return [...seen].map(([id, label]) => ({ id, label }));
  }, [details]);

  return <LibraryContent key={saved === '1' ? 'saved' : 'all'} savedOnly={saved === '1'} todaysModels={todaysModels} />;
}
