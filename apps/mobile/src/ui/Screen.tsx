import type { ComponentProps, ReactNode } from 'react';
import { Platform, RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useKeyboardOpen } from './useKeyboardOpen';
import { Text } from './Text';
import { color, space } from './tokens';

/** Large-title header used at the top of each tab, in the style of iOS large titles. */
export function LargeHeader({ title, subtitle, trailing }: { title: string; subtitle?: string; trailing?: ReactNode }) {
  return (
    <View style={styles.header}>
      <View style={styles.headerText}>
        <Text variant="display" accessibilityRole="header">{title}</Text>
        {subtitle ? <Text variant="callout" tone="secondary">{subtitle}</Text> : null}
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
  secondaryAction,
  topInset = true,
  refreshing,
  onRefresh,
  contentStyle,
  scrollLabel,
  scrollProps,
  scroll = true,
  testID,
  banner,
}: {
  children: ReactNode;
  footer?: ReactNode;
  /** A second footer button that returns when the keyboard is dismissed on small phones. */
  secondaryAction?: ReactNode;
  topInset?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  contentStyle?: StyleProp<ViewStyle>;
  /** Make a text-only region keyboard scrollable when its controls are in the footer. */
  scrollLabel?: string;
  scrollProps?: Pick<ComponentProps<typeof ScrollView>, 'ref' | 'onLayout' | 'onScroll' | 'scrollEventThrottle'>;
  scroll?: boolean;
  testID?: string;
  banner?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const padding = [styles.content, contentStyle];
  return (
    <View style={[styles.root, topInset && { paddingTop: insets.top }]} testID={testID}>
      {banner}
      {scroll ? (
        <ScrollView
          {...scrollProps}
          style={styles.root}
          tabIndex={Platform.OS === 'web' && scrollLabel ? 0 : undefined}
          accessibilityLabel={scrollLabel}
          contentContainerStyle={[padding, { paddingBottom: footer ? space.xxl : insets.bottom + space.xxxl }]}
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
          keyboardShouldPersistTaps="handled"
          // On web even scrolling a programmatically focused input into view dismisses it.
          keyboardDismissMode={Platform.OS === 'web' ? 'none' : 'on-drag'}
          refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={color.action.primary} colors={[color.action.primary]} /> : undefined}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.root, padding]}>{children}</View>
      )}
      {footer ? <ScreenFooter secondaryAction={secondaryAction}>{footer}</ScreenFooter> : null}
    </View>
  );
}

export function ScreenFooter({ children, secondaryAction }: { children: ReactNode; secondaryAction?: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { height, fontScale } = useWindowDimensions();
  const typing = useKeyboardOpen() && Platform.OS === 'android';
  const compact = typing && (height < 700 || fontScale > 1.25);
  return (
    <View style={[styles.footer, typing ? { paddingVertical: space.sm } : { paddingBottom: Math.max(insets.bottom, space.lg) }]}>
      <View style={styles.footerContent}>
        {children}
        {!compact && secondaryAction}
      </View>
    </View>
  );
}

export function Footer({ children }: { children: ReactNode }) {
  return <View style={styles.footerRow}>{children}</View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas },
  content: { paddingTop: space.lg, paddingHorizontal: space.xxl, gap: space.lg, width: '100%', maxWidth: 720, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: space.md, paddingTop: space.sm, paddingBottom: space.xs },
  headerText: { flex: 1, gap: 2 },
  footer: {
    backgroundColor: color.bg.canvas,
    paddingHorizontal: space.xxl,
    paddingTop: space.md,
    gap: space.sm,
  },
  footerContent: { width: '100%', maxWidth: 680, alignSelf: 'center', gap: space.sm },
  footerRow: { flexDirection: 'row', gap: space.sm, alignItems: 'center', width: '100%', maxWidth: 720, alignSelf: 'center' },
});
