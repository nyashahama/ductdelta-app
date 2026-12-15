import { StyleSheet } from 'react-native';

import { draftText } from '@/messages';
import { color, Icon, PressableScale, Text } from '@/ui';

/** Keep recovery above the keyboard, separate from submitting the form. */
export function DraftRetry({ retry }: { retry: () => void }) {
  return (
    <PressableScale accessibilityRole="button" accessibilityLabel={draftText.retryLabel}
      accessibilityHint={draftText.checkSpace} onPress={retry} style={styles.retry}>
      <Icon name="refresh" size={20} tint={color.danger.text} />
      <Text variant="smallStrong" tone="danger" accessibilityLiveRegion="polite" style={{ flexShrink: 1 }}>{draftText.retry}</Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  retry: {
    minHeight: 48, borderRadius: 14, paddingHorizontal: 12, backgroundColor: color.danger.bg,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
  },
});
