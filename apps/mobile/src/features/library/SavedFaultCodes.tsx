import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';

import type { Asset } from '@/api/schemas';
import { useLibraryPrefetch } from '@/features/jobs/queries';
import { libraryText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { Button, Text } from '@/ui';

import { FaultCodeRow, useCompactReferences } from './ReferenceRows';

export function SavedFaultCodes({ asset }: { asset: Asset }) {
  const { cache } = useData();
  const compact = useCompactReferences();
  const [download] = useLibraryPrefetch([asset]);
  const [limit, setLimit] = useState(3);
  const model = asset.equipment_model_id;
  const { data: codes } = useQuery({
    queryKey: ['library-saved', model, 'fault-codes'],
    queryFn: () => model ? cache.savedFaultCodes(model) : [],
  });
  if (download?.data === 'changed' || !codes?.length) return null;
  return (
    <View>
      <Text variant="title3" accessibilityRole="header">{libraryText.savedCodes}</Text>
      {codes.slice(0, limit).map((code) => <FaultCodeRow compact={compact} key={code.id} code={code} />)}
      {codes.length > limit ? (
        <Button variant="quiet" block label={libraryText.moreCodes} onPress={() => setLimit(n => n + 10)} />
      ) : null}
    </View>
  );
}
