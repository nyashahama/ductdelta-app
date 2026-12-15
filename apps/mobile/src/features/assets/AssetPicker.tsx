import { useRef, useState } from 'react';
import { StyleSheet, useWindowDimensions, View, type TextInputInstance } from 'react-native';

import { listAssets } from '@/api/endpoints';
import { equipmentSearchLimit, type Asset } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { assetText, commonText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { Button, color, Icon, PressableScale, radius, Sheet, space, Text } from '@/ui';
import { SearchField } from '@/ui/SearchField';
import { useKeyboardOpen } from '@/ui/useKeyboardOpen';
import { equipmentName } from '@/ui/format';

import { DirectoryResults } from './DirectoryResults';

/** Finds a unit already on file by site, address, make, model or serial. */
export function AssetPicker({ visible, onClose, onPick, onScan }: { visible: boolean; onClose: () => void; onPick: (asset: Asset) => void; onScan: () => void }) {
  const api = useApi();
  const { cache } = useData();
  const [q, setQ] = useState('');
  const field = useRef<TextInputInstance>(null);
  const keyboardOpen = useKeyboardOpen();
  const { width, fontScale } = useWindowDimensions();
  const compact = width / fontScale < 300;
  const scan = <Button label={assetText.scanInstead} variant="ghost" icon="camera-outline" size="large" block onPress={onScan} />;
  return (
    <Sheet
      visible={visible}
      fillHeight
      onClose={() => { setQ(''); onClose(); }}
      title={assetText.chooseUnit}
      footer={keyboardOpen ? null : scan}
    >
      <SearchField input={field} label={assetText.searchUnits} value={q} onChange={setQ} placeholder={assetText.unitHint} maxLength={equipmentSearchLimit} testID="asset-search" />
      {!q && !keyboardOpen ? <Text variant="footnote" tone="secondary">{assetText.findBy}</Text> : null}
      <DirectoryResults<Asset> name="assets" visible={visible} search={q}
        fetchPage={(term, cursor, signal) => listAssets(api, { q: term || undefined, cursor }, signal)}
        readSaved={term => cache.savedAssets(term)}
        remember={items => cache.rememberDirectory('assets', items)}
        render={asset => (
          <PressableScale
            depth={0.98}
            onPress={() => { setQ(''); onPick(asset); }}
            accessibilityRole="button"
            accessibilityLabel={[equipmentName(asset), asset.site_name, asset.site_address, asset.serial].filter(Boolean).join(', ')}
            style={[styles.row, compact && styles.compact]}
            testID={`asset-${asset.id}`}
          >
            {!compact && (
              <View style={styles.icon}>
                <Icon name="hvac" size={22} tint={color.action.primary} />
              </View>
            )}
            <View style={styles.text}>
              <Text variant={compact ? 'smallStrong' : 'bodyStrong'}>{equipmentName(asset)}</Text>
              {asset.serial ? <Text variant="footnote">{commonText.serialShort(asset.serial)}</Text> : null}
              {asset.site_name ? <Text variant="footnote" tone="secondary">{asset.site_name}</Text> : null}
              {asset.site_address ? <Text variant="footnote" tone="secondary">{asset.site_address}</Text> : null}
            </View>
            <Icon name="chevron-right" size={20} tint={color.text.muted} />
          </PressableScale>
        )}
      />
      {keyboardOpen && scan}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 64, paddingVertical: space.md, paddingHorizontal: space.md, borderRadius: radius.button, backgroundColor: color.bg.surface },
  compact: { paddingVertical: space.sm, gap: space.sm },
  icon: { width: 40, height: 40, borderRadius: 10, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, gap: 2 },
});
