import { useQuery } from '@tanstack/react-query';

import { findUnit } from '@/api/endpoints';
import type { Asset, AssetIdentification } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { cachedRead } from '@/offline/cache';
import { useData } from '@/offline/DataProvider';
import { useListAccess } from '@/offline/useListAccess';
import { useOnline } from '@/offline/network';
import { useDebounced } from '@/ui/useDebounced';

import { sameUnit } from './identification';

export function useMatchingUnit(make: string, serial: string, scan: AssetIdentification | null) {
  const api = useApi();
  const { cache } = useData();
  const online = useOnline();
  const access = useListAccess(['directory', 'assets']);
  const manufacturer = useDebounced(make.trim(), 300);
  const number = useDebounced(serial.trim(), 300);
  const settled = manufacturer === make.trim() && number === serial.trim();
  const scanned = scan && scan.fields.manufacturer.value === make && scan.fields.serial.value === serial;
  const lookup = (online || !access.refusal) && !scanned && !!make.trim() && !!serial.trim();

  const query = useQuery({
    queryKey: ['assets', 'identity', manufacturer, number, online],
    enabled: lookup && settled,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const saved = () => cache.savedAssets(number);
      const page = online ? await cachedRead<{ items: Asset[] }>(
        () => access.read(signal, () => findUnit(api, manufacturer, number, signal)),
        () => access.refusal ? Promise.resolve(null) : saved(),
        ({ items }) => items.length ? cache.rememberDirectory('assets', items) : Promise.resolve(),
        'directory',
      ) : await saved();
      const asset = page?.items.find(unit => sameUnit(unit, manufacturer, number));
      return asset ? { asset, saved: !!page?._offline } : null;
    },
  });

  // This is an offer to reuse a unit. A missing connection cannot block a new
  // visit. The server rechecks uniqueness when it receives the queued change.
  return {
    checking: lookup && (!settled || query.isPending),
    match: scanned
      ? scan.existing_asset && { asset: scan.existing_asset, saved: false }
      : lookup && settled && !access.refusal && !query.isError ? query.data : null,
  };
}
