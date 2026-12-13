import { StyleSheet, View } from 'react-native';

import { commonText } from '@/messages';

import { Text } from './Text';
import { color } from './tokens';

export function Wordmark() {
  return (
    <View style={styles.lockup}>
      <View style={styles.mark}>
        {[0, 1, 2].map((i) => <View key={i} style={styles.stroke} />)}
      </View>
      <Text variant="title3" chrome>{commonText.appName}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  lockup: { flexDirection: 'row', gap: 7, alignItems: 'center', minHeight: 38 },
  mark: { flexDirection: 'row', gap: 2, width: 29, paddingLeft: 4 },
  stroke: { backgroundColor: color.action.primary, height: 22, width: 6, borderRadius: 1.2, transform: [{ rotate: '24deg' }] },
});
