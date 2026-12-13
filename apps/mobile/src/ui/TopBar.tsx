import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { View, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { commonText } from '@/messages';

import { IconButton } from './Button';
import { Text } from './Text';
import { color } from './tokens';

export function TopBar({ title, onBack, backLabel = commonText.back, trailing }: { title: string; onBack?: () => void; backLabel?: string; trailing?: ReactNode }) {
  const inset = useSafeAreaInsets();
  return (
    <View style={{ paddingTop: inset.top, backgroundColor: color.bg.canvas }}>
      <View style={styles.row}>
        <IconButton icon="arrow-left" label={backLabel} onPress={onBack ?? (() => router.canGoBack() ? router.back() : router.replace('/'))} />
        <Text align="center" variant="headline" chrome accessibilityRole="header" style={styles.title}>{title}</Text>
        <View style={styles.action}>{trailing}</View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 64, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12 },
  title: { flex: 1 },
  action: { minWidth: 48, alignItems: 'flex-end' },
});
