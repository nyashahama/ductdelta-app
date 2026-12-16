import { useRef, useState, type ReactNode, type RefObject } from 'react';
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, TextInput, useWindowDimensions, View, type ScrollViewInstance, type StyleProp, type ViewInstance, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { revealInForm } from './reveal';
import { useKeyboardOpen } from './useKeyboardOpen';
import { usePullRefresh } from './usePullRefresh';
import { afterFormLayout } from './useNewEntry';
import { Text } from './Text';
import { color, space } from './tokens';

/** Large-title header used at the top of each tab, in the style of iOS large titles. */
export function LargeHeader({ title, subtitle, trailing }: { title: string; subtitle?: string; trailing?: ReactNode }) {
  const { width, fontScale } = useWindowDimensions();
  return (
    <View style={styles.header}>
      <View style={styles.headerText}>
        <Text variant={width / fontScale < 290 ? 'title2' : 'display'} accessibilityRole="header">{title}</Text>
        {subtitle ? <Text variant="callout" tone="secondary">{subtitle}</Text> : null}
      </View>
      {trailing}
    </View>
  );
}

/** Native stack modals and custom headers put the form below the window
 * origin. Only the space above its parent is missing from its local frame. */
function IOSForm({ children, style, testID }: { children: ReactNode; style: StyleProp<ViewStyle>; testID?: string }) {
  const { height } = useWindowDimensions();
  const [offset, setOffset] = useState(0);
  return (
    <KeyboardAvoidingView style={style} testID={testID} behavior="padding" keyboardVerticalOffset={offset}
      onLayout={({ nativeEvent: { layout } }) => setOffset(height - layout.height - layout.y)}>
      {children}
    </KeyboardAvoidingView>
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
  onRefresh?: () => Promise<unknown>;
  contentStyle?: StyleProp<ViewStyle>;
  /** Make a text-only region keyboard scrollable when its controls are in the footer. */
  scrollLabel?: string;
  scrollProps?: {
    ref: RefObject<ScrollViewInstance | null>;
    /** Include this field’s label and hint when there’s room above the keyboard. */
    field?: RefObject<ViewInstance | null>;
    showFeedback?: () => boolean;
  };
  scroll?: boolean;
  testID?: string;
  banner?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const padding = [styles.content, contentStyle];
  const pull = usePullRefresh(onRefresh);
  const Frame = Platform.OS === 'ios' ? IOSForm : View;
  const ownScroll = useRef<ScrollViewInstance>(null);
  const scroller = scrollProps?.ref ?? ownScroll;
  function revealFocusedField() {
    if (scrollProps?.showFeedback?.()) return;
    // A storage warning can shorten the form after the keyboard is open.
    if (Platform.OS === 'web') {
      const host = scroller.current;
      const active = document.activeElement;
      if (!(host instanceof HTMLElement) || !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)
        || !host.contains(active)) return;
      const group = active.parentElement;
      const target = group && group.getBoundingClientRect().height <= host.clientHeight ? group : active;
      target.scrollIntoView({ block: 'nearest' });
      return;
    }
    const input = TextInput.State.currentlyFocusedInput();
    // A sheet or another route may own the first responder.
    if (!input || !scroller.current?.contains(input)) return;
    // TextField places the label and feedback alongside the input. During
    // manual corrections this may be a different field from the first error.
    revealInForm(scroller.current, input, false, scrollProps?.field?.current ?? input.parentElement);
  }
  return (
    <Frame style={[styles.root, topInset && { paddingTop: insets.top }]} testID={testID}>
      {banner}
      {scroll ? (
        <ScrollView
          ref={scroller}
          // Android can finish scrolling to the input after the resize,
          // hiding its hint. Measure the form once that layout has mounted.
          onLayout={scrollProps || Platform.OS === 'ios' ? () => { afterFormLayout(revealFocusedField); } : undefined}
          // Moving between two entries with the keyboard up may not resize
          // the form. Wait for the input to become the first responder.
          onFocus={scrollProps ? () => { requestAnimationFrame(revealFocusedField); } : undefined}
          style={styles.root}
          tabIndex={Platform.OS === 'web' && scrollLabel ? 0 : undefined}
          accessibilityLabel={scrollLabel}
          contentContainerStyle={[padding, { paddingBottom: footer ? space.xxl : insets.bottom + space.xxxl }]}
          keyboardShouldPersistTaps="handled"
          // On web even scrolling a programmatically focused input into view dismisses it.
          keyboardDismissMode={Platform.OS === 'web' ? 'none' : 'on-drag'}
          refreshControl={onRefresh ? <RefreshControl {...pull} tintColor={color.action.primary} colors={[color.action.primary]} /> : undefined}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.root, padding]}>{children}</View>
      )}
      {footer ? <ScreenFooter secondaryAction={secondaryAction}>{footer}</ScreenFooter> : null}
    </Frame>
  );
}

export function ScreenFooter({ children, secondaryAction }: { children: ReactNode; secondaryAction?: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { height, fontScale } = useWindowDimensions();
  const typing = useKeyboardOpen();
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
