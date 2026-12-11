import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { describeError } from '@/api/errors';
import { listAssets } from '@/api/endpoints';
import type { Asset } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { useOnline } from '@/offline/network';
import { Button, color, Icon, PressableScale, radius, Sheet, space, Text, TextField } from '@/ui';
import { equipmentName } from '@/ui/format';

function useDebounced<T>(value: T, ms: number): T {
  const [current, setCurrent] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setCurrent(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return current;
}

/** Finds a unit already on file by site, make, model or serial. */
export function AssetPicker({ visible, onClose, onPick, onScan }: { visible: boolean; onClose: () => void; onPick: (asset: Asset) => void; onScan: () => void }) {
  const api = useApi();
  const online = useOnline();
  const [q, setQ] = useState('');
  const term = useDebounced(q.trim(), 250);
  const results = useQuery({
    queryKey: ['assets', term],
    enabled: visible && online,
    queryFn: () => listAssets(api, { q: term || undefined }),
    staleTime: 30_000,
  });

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Choose a unit"
      subtitle="Search by site, make, model or serial."
      footer={<Button label="Scan the nameplate instead" variant="ghost" icon="camera-outline" size="large" block onPress={onScan} />}
    >
      <TextField label="Search units" value={q} onChangeText={setQ} placeholder="e.g. Main St or 48TC" autoCorrect={false} returnKeyType="search" testID="asset-search" />
      {!online ? (
        <Text variant="callout" tone="secondary">
          Searching units needs a connection. Scan the nameplate to enter it by hand.
        </Text>
      ) : results.isPending ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.action.primary} />
        </View>
      ) : results.error ? (
        <Text variant="callout" tone="danger">
          {describeError(results.error)}
        </Text>
      ) : results.data.items.length === 0 ? (
        <Text variant="callout" tone="secondary">
          {term ? `No units match “${term}”.` : 'No units on file yet. Scan the nameplate to add one.'}
        </Text>
      ) : (
        results.data.items.map((asset) => (
          <PressableScale
            key={asset.id}
            depth={0.98}
            onPress={() => onPick(asset)}
            accessibilityRole="button"
            accessibilityLabel={`${equipmentName(asset)}, ${asset.site_name ?? ''}`}
            style={styles.row}
            testID={`asset-${asset.id}`}
          >
            <View style={styles.icon}>
              <Icon name="hvac" size={22} tint={color.action.primary} />
            </View>
            <View style={styles.text}>
              <Text variant="bodyStrong" numberOfLines={1}>
                {equipmentName(asset)}
              </Text>
              <Text variant="footnote" tone="secondary" numberOfLines={1}>
                {[asset.site_name, asset.serial ? `S/N ${asset.serial}` : null].filter(Boolean).join(' · ')}
              </Text>
            </View>
            <Icon name="chevron-right" size={20} tint={color.text.muted} />
          </PressableScale>
        ))
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  center: { paddingVertical: space.xl, alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 64, paddingHorizontal: space.md, borderRadius: radius.button, backgroundColor: color.bg.surface },
  icon: { width: 40, height: 40, borderRadius: 10, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, gap: 2 },
});
