import { useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';

import { useJobDetails, useJobs } from '@/features/jobs/queries';
import { LibraryContent } from '@/features/library/LibraryContent';

export default function Library() {
  const { saved } = useLocalSearchParams<{ saved?: string }>();
  const jobs = useJobs('me');
  const active = (jobs.data?.items ?? []).filter((job) => job.status === 'in_progress');
  const open = (jobs.data?.items ?? []).filter((job) => job.status === 'open');
  const details = useJobDetails([...active, ...open].filter((job, index) => index < 25 || job.fix_record_ids));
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
