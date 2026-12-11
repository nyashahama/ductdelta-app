import { Linking, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { updateUrl } from '@/config';
import { useSyncState } from '@/offline/DataProvider';
import { Banner, Button, color, Icon, space, Text } from '@/ui';

/** Shown when the server answers 426: this build is older than it supports. */
export default function UpdateRequired() {
  const insets = useSafeAreaInsets();
  const sync = useSyncState();
  const unsent = sync.pending + sync.needsAttention;
  return (
    <View style={[styles.root, { paddingTop: insets.top + space.huge, paddingBottom: insets.bottom + space.xl }]}>
      <View style={styles.icon}>
        <Icon name="cellphone-arrow-down" size={40} tint={color.action.primary} />
      </View>
      <Text variant="display" align="center" accessibilityRole="header">
        Update DuctDelta
      </Text>
      <Text variant="body" tone="secondary" align="center">
        This version is too old to talk to the server. Install the latest version to keep working.
      </Text>
      {unsent > 0 ? (
        <Banner tone="verified" title="Your work is safe">
          {`${unsent} saved ${unsent === 1 ? 'change stays' : 'changes stay'} on this phone and will send after the update.`}
        </Banner>
      ) : null}
      <View style={styles.spacer} />
      {updateUrl ? (
        <Button label="Get the update" size="large" block icon="download" onPress={() => void Linking.openURL(updateUrl)} />
      ) : (
        <Text variant="callout" tone="secondary" align="center">
          Update from your app store, or ask your admin for the latest build.
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas, paddingHorizontal: space.xxl, gap: space.lg, alignItems: 'stretch' },
  icon: {
    alignSelf: 'center',
    width: 88,
    height: 88,
    borderRadius: 28,
    backgroundColor: color.action.secondaryBg,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.md,
  },
  spacer: { flex: 1 },
});
