import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';

import { commonText, jobText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { localPageImages } from '@/offline/pageImages';
import { ListRow } from '@/ui';

import { savedCoverage } from './manualDownloads';

export function useManualCoverage(model?: string | null, context: 'day' | 'job' = 'day') {
  const { cache } = useData();
  const online = useOnline();
  const result = useQuery({
    queryKey: ['library-saved', 'coverage', model, online],
    enabled: !!model,
    networkMode: 'always',
    queryFn: () => savedCoverage(cache, model!, localPageImages),
    retry: false,
  });
  if (!model) return undefined;
  if (result.isError) return jobText.checkPages;
  if (!result.data) return jobText.checkingPages;
  const status = jobText.coverage[result.data];
  if (context === 'day') return status;
  const action = online ? jobText.prepareManual
    : result.data === 'none' ? jobText.downloadWhenOnline : jobText.openOffline;
  return `${status}. ${action}`;
}

export function ManualCoverage({ model, id, jobId }: { model: string; id: string; jobId: string }) {
  const subtitle = useManualCoverage(model, 'job');
  return <ListRow title={commonText.serviceManual} icon="book-open-variant" subtitle={subtitle}
    accessibilityLabel={commonText.serviceManual + '. ' + subtitle}
    onPress={() => router.push({ pathname: '/manual/[id]', params: { id, jobId } })} />;
}
