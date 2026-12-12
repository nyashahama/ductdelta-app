import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { listAssets } from '@/api/endpoints';
import type { Asset } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { useData } from '@/offline/DataProvider';
import { Button, color, Icon, PressableScale, radius, Sheet, space, Text, TextField } from '@/ui';
import { equipmentName } from '@/ui/format';

import { DirectoryResults } from './DirectoryResults';

/** Finds a unit already on file by site, address, make, model or serial. */
export function AssetPicker({ visible, onClose, onPick, onScan }: { visible: boolean; onClose: () => void; onPick: (asset: Asset) => void; onScan: () => void }) {
  const api = useApi();
  const { cache } = useData();
  const [q, setQ] = useState('');
  return (
    <Sheet
      visible={visible}
      onClose={() => { setQ(''); onClose(); }}
      title="Choose a unit"
      subtitle="Search by site, address, make, model or serial."
      footer={<Button label="Scan the nameplate instead" variant="ghost" icon="camera-outline" size="large" block onPress={onScan} />}
    >
      <TextField label="Search units" value={q} onChangeText={setQ} placeholder="e.g. Main St or 48TC" autoCorrect={false} maxLength={200} returnKeyType="search" testID="asset-search" />
      <DirectoryResults<Asset> name="assets" visible={visible} search={q}
        fetchPage={(term, cursor) => listAssets(api, { q: term || undefined, cursor })}
        readSaved={term => cache.savedAssets(term)}
        remember={items => cache.rememberDirectory('assets', items)}
        render={asset => (
          <PressableScale
            depth={0.98}
            onPress={() => { setQ(''); onPick(asset); }}
            accessibilityRole="button"
            accessibilityLabel={[equipmentName(asset), asset.site_name, asset.site_address, asset.serial].filter(Boolean).join(', ')}
            style={styles.row}
            testID={`asset-${asset.id}`}
          >
            <View style={styles.icon}>
              <Icon name="hvac" size={22} tint={color.action.primary} />
            </View>
            <View style={styles.text}>
              <Text variant="bodyStrong">{equipmentName(asset)}</Text>
              {asset.serial ? <Text variant="footnote">{`S/N ${asset.serial}`}</Text> : null}
              {asset.site_name ? <Text variant="footnote" tone="secondary">{asset.site_name}</Text> : null}
              {asset.site_address ? <Text variant="footnote" tone="secondary">{asset.site_address}</Text> : null}
            </View>
            <Icon name="chevron-right" size={20} tint={color.text.muted} />
          </PressableScale>
        )}
      />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 64, paddingVertical: space.md, paddingHorizontal: space.md, borderRadius: radius.button, backgroundColor: color.bg.surface },
  icon: { width: 40, height: 40, borderRadius: 10, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, gap: 2 },
});
