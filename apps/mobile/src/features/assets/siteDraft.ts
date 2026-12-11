import { useQuery } from '@tanstack/react-query';

import type { SiteChoice } from './SitePicker';

export const siteDraftKey = (jobId: string) => ['job-site-draft', jobId] as const;

export function useSiteDraft(jobId: string): SiteChoice | null {
  const { data } = useQuery({ queryKey: siteDraftKey(jobId), enabled: false, queryFn: (): SiteChoice | null => null });
  return data ?? null;
}
