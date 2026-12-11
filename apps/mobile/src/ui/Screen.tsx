import type { ReactNode } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from './Text';
import { color, shadow, space } from './tokens';
import { tabBarTopInset } from './tabBarInset';

/** Large-title header used at the top of each tab, in the style of iOS large titles. */
export function LargeHeader({ title, subtitle, trailing }: { title: string; subtitle?: string; trailing?: ReactNode }) {
  return (
    <View style={styles.header}>
      <View style={styles.headerText}>
        {subtitle ? (
          <Text variant="kicker" tone="secondary">
            {subtitle}
          </Text>
        ) : null}
        <Text variant="display" accessibilityRole="header">
          {title}
        </Text>
      </View>
      {trailing}
    </View>
  );
}

/**
 * A scrolling screen with safe-area padding. `footer` stays pinned above the
 * home indicator, where a thumb rests, for the screen's primary action.
 */
export function Screen({
  children,
  footer,
  topInset = true,
  tab = false,
  refreshing,
  onRefresh,
  contentStyle,
  scroll = true,
  testID,
  banner,
}: {
  children: ReactNode;
  footer?: ReactNode;
  topInset?: boolean;
  /** A tab's root screen, which leaves room for the web tab bar. */
  tab?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  contentStyle?: StyleProp<ViewStyle>;
  scroll?: boolean;
  testID?: string;
  banner?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const padding = [styles.content, { paddingTop: topInset ? insets.top + (tab ? tabBarTopInset : 0) + space.sm : space.lg }, contentStyle];
  return (
    <View style={styles.root} testID={testID}>
      {banner}
      {scroll ? (
        <ScrollView
          style={styles.root}
          contentContainerStyle={[padding, { paddingBottom: footer ? space.xxl : insets.bottom + space.xxxl }]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={color.action.primary} colors={[color.action.primary]} /> : undefined}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.root, padding]}>{children}</View>
      )}
      {footer ? <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, space.lg) }]}>{footer}</View> : null}
    </View>
  );
}

export function Footer({ children }: { children: ReactNode }) {
  return <View style={styles.footerRow}>{children}</View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas },
  content: { paddingHorizontal: space.xl, gap: space.lg, width: '100%', maxWidth: 720, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: space.md, paddingTop: space.sm, paddingBottom: space.xs },
  headerText: { flex: 1, gap: 2 },
  footer: {
    backgroundColor: color.bg.canvas,
    paddingHorizontal: space.xl,
    paddingTop: space.md,
    gap: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.border.subtle,
    ...shadow.bar,
  },
  footerRow: { flexDirection: 'row', gap: space.sm, alignItems: 'center', width: '100%', maxWidth: 720, alignSelf: 'center' },
});
