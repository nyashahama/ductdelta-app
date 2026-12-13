import { StyleSheet } from 'react-native';

import { color, Icon, PressableScale, Text } from '@/ui';

/** Keep recovery above the keyboard, separate from submitting the form. */
export function DraftRetry({ retry }: { retry: () => void }) {
  return (
    <PressableScale accessibilityRole="button" accessibilityLabel="Draft not saved. Retry saving draft"
      accessibilityHint="Check the free space on your phone." onPress={retry} style={styles.retry}>
      <Icon name="refresh" size={20} tint={color.danger.text} />
      <Text variant="smallStrong" tone="danger" accessibilityLiveRegion="polite" style={{ flexShrink: 1 }}>Draft not saved. Retry</Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  retry: {
    minHeight: 48, borderRadius: 14, paddingHorizontal: 12, backgroundColor: color.danger.bg,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
  },
});
