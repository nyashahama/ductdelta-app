import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type ScrollViewInstance, type TextInputInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { commonText } from '@/messages';

import { AppModal } from './AppModal';
import { IconButton } from './Button';
import { Text } from './Text';
import { color, radius, space } from './tokens';

/** A bottom sheet for one focused choice: skip reasons, feedback, a quick note. */
export function Sheet({
  visible,
  onClose,
  onDismiss,
  focusOnShow,
  title,
  subtitle,
  expanded,
  fillHeight,
  children,
  footer,
  detail,
  testID,
}: {
  visible: boolean;
  onClose: () => void;
  /** Native iOS dismissal completes after the fade. */
  onDismiss?: () => void;
  focusOnShow?: RefObject<TextInputInstance | null>;
  title: string;
  subtitle?: string;
  expanded?: boolean;
  /** Keep search and actions stationary as the number of results changes. */
  fillHeight?: boolean;
  children?: ReactNode;
  footer?: ReactNode;
  /** Keep the sheet mounted behind a full-screen detail in this same dialog. */
  detail?: { content: ReactNode; onClose: () => void };
  testID?: string;
}) {
  const insets = useSafeAreaInsets();
  const body = useRef<ScrollViewInstance>(null);
  // Credit the space already reserved for the home indicator when the
  // keyboard opens, so the focused field never jumps between two layouts.
  const bottom = Math.max(insets.bottom, space.lg);
  const { height, fontScale } = useWindowDimensions();
  const [constrained, setConstrained] = useState(false);
  // Leave room for the keyboard before the dialog requests focus. On small
  // phones Android moves focus to Close if the field briefly has no height.
  const short = constrained || height < 650 || (height < 740 && fontScale > 1.2);
  const description = subtitle ? <Text variant="callout" tone="secondary">{subtitle}</Text> : null;

  const pendingFocus = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLayoutEffect(() => () => clearTimeout(pendingFocus.current), [visible, focusOnShow]);

  function shown() {
    if (!visible) return;
    const field = focusOnShow?.current;
    if (Platform.OS !== 'android') {
      field?.focus();
      // A menu closing in the same commit can still intercept focus.
      // Let it release the field before a single retry.
      if (Platform.OS === 'web' && field && !field.isFocused()) {
        clearTimeout(pendingFocus.current);
        pendingFocus.current = setTimeout(() => {
          if (focusOnShow?.current === field) field.focus();
        }, 0);
      }
      return;
    }
    if (field) {
      field.focus();
      // Android can grant focus before the dialog owns the keyboard. RN
      // skips focus() for the same field, so release it before one retry.
      clearTimeout(pendingFocus.current);
      pendingFocus.current = setTimeout(() => {
        if (focusOnShow?.current !== field || !field.isFocused() || Keyboard.isVisible()) return;
        field.blur();
        field.focus();
      }, 175);
      return;
    }
    // Android can scroll past the first steps to a selectable note
    // during layout. Keep later keyboard and accessibility scrolling.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      body.current?.scrollTo({ y: 0, animated: false });
    }));
  }

  return (
    <AppModal visible={visible} transparent animationType="fade"
      statusBarTranslucent navigationBarTranslucent onRequestClose={detail?.onClose ?? onClose} onDismiss={onDismiss} onShow={shown}>
      <KeyboardAvoidingView style={[styles.fill, detail && styles.hidden]} behavior={Platform.OS === 'web' ? undefined : 'padding'}
        keyboardVerticalOffset={space.sm - bottom}>
        <View style={[styles.fill, (expanded || short) && { paddingTop: insets.top }]}
          onLayout={({ nativeEvent }) => setConstrained(nativeEvent.layout.height < 420)}>
          <Pressable style={styles.backdrop} onPress={onClose} accessibilityRole="button" accessibilityLabel={commonText.close} />
          <View
            testID={testID}
            style={[
              styles.sheet,
              fillHeight && styles.stretch,
              expanded && styles.expandedSheet,
              short && styles.shortSheet,
              { paddingBottom: bottom },
            ]}
            accessibilityViewIsModal
          >
            {expanded || short ? null : <View style={styles.grabber} />}
            <View style={[styles.header, (expanded || short) && styles.expandedHeader]}>
              <View style={styles.headerText}>
                <Text variant="title3" accessibilityRole="header" numberOfLines={short ? 2 : undefined} chrome>
                  {title}
                </Text>
                {short ? null : description}
              </View>
              <IconButton icon="close" label={commonText.closeSheet} onPress={onClose} tone="tinted" />
            </View>
            <ScrollView
              ref={body}
              style={fillHeight ? styles.stretch : styles.body}
              tabIndex={Platform.OS === 'web' ? 0 : undefined}
              accessibilityLabel={Platform.OS === 'web' ? title : undefined}
              contentContainerStyle={[styles.bodyContent, expanded && styles.expandedBody]}
              keyboardShouldPersistTaps="handled"
              bounces={false}
            >
              {short && !focusOnShow ? description : null}
              {children}
              {short && focusOnShow ? description : null}
            </ScrollView>
            {footer ? <View style={[styles.footer, short && { paddingTop: space.xs }]}>{footer}</View> : null}
          </View>
        </View>
      </KeyboardAvoidingView>
      {detail?.content}
    </AppModal>
  );
}

const styles = StyleSheet.create({
  hidden: { display: 'none' },
  fill: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: color.overlay },
  sheet: {
    backgroundColor: color.bg.canvas,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    paddingHorizontal: space.xl,
    maxHeight: '88%',
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
  },
  expandedSheet: { maxHeight: '100%', maxWidth: 480, paddingTop: space.sm },
  shortSheet: { maxHeight: '100%', paddingTop: space.sm },
  expandedHeader: { alignItems: 'center', marginBottom: space.xs },
  expandedBody: { paddingBottom: 0 },
  grabber: { alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: color.border.subtle, marginTop: space.sm, marginBottom: space.md },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, marginBottom: space.md },
  headerText: { flex: 1, gap: space.xs },
  stretch: { flex: 1 },
  body: { flexGrow: 0 },
  bodyContent: { gap: space.sm, paddingBottom: space.md },
  footer: { paddingTop: space.md, gap: space.sm },
});
