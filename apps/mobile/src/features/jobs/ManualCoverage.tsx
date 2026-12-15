import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';

import { commonText, jobText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { localPageImages } from '@/offline/pageImages';
import { ListRow } from '@/ui';

import { savedCoverage } from './manualDownloads';

export function useManualCoverage(model?: string | null) {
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
  return result.data ? jobText.coverage[result.data] : jobText.checkingPages;
}

export function ManualCoverage({ model, id, jobId }: { model: string; id: string; jobId: string }) {
  const status = useManualCoverage(model);
  const next = useOnline() ? jobText.prepareManual : jobText.openOffline;
  const subtitle = status === jobText.checkingPages ? status : `${status}. ${next}`;
  return <ListRow title={commonText.serviceManual} icon="book-open-variant" subtitle={subtitle}
    accessibilityLabel={commonText.serviceManual + '. ' + subtitle}
    onPress={() => router.push({ pathname: '/manual/[id]', params: { id, jobId } })} />;
}
