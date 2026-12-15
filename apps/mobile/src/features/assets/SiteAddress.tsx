import * as Clipboard from 'expo-clipboard';
import { Linking, Platform, StyleSheet, View } from 'react-native';

import { assetText } from '@/messages';
import { color, Icon, IconButton, PressableScale, space, Text, touch, useToast } from '@/ui';

/** Only hand an address to another app when the technician asks. */
export function SiteAddress({ address }: { address?: string | null }) {
  const toast = useToast();
  const value = address?.trim() ?? '';
  if (!value) return null;

  async function openMaps() {
    const prefix = Platform.OS === 'android' ? 'geo:0,0?q=' : 'https://maps.apple.com/?q=';
    try {
      await Linking.openURL(prefix + encodeURIComponent(value));
    } catch {
      toast(assetText.mapsFailed, 'warning');
    }
  }

  async function copy() {
    const copied = await Clipboard.setStringAsync(value, { android: { isSensitive: true } }).catch(() => false);
    if (copied) toast(assetText.addressCopied);
    else toast(assetText.copyFailed, 'warning');
  }

  return (
    <View style={styles.row}>
      <View style={styles.content}>
        <Text variant="callout" selectable>{value}</Text>
        <PressableScale style={styles.link} accessibilityRole="button" accessibilityLabel={assetText.openAddress(value)} onPress={openMaps}>
          <Icon name="map-marker-outline" size={20} tint={color.action.primary} />
          <Text variant="smallStrong" tone="action" style={styles.label}>{assetText.openMaps}</Text>
        </PressableScale>
      </View>
      <IconButton icon="content-copy" label={assetText.copyAddress} tone="tinted" onPress={copy} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingTop: space.sm },
  content: { flex: 1 },
  link: { flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: touch.min, alignSelf: 'flex-start', maxWidth: '100%' },
  label: { flexShrink: 1 },
});
