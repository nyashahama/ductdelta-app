import { forwardRef, useId, useState, type Ref } from 'react';
import { Platform, StyleSheet, TextInput, View, type TextInputInstance, type TextInputProps, type ViewInstance } from 'react-native';

import { releaseHiddenFocus } from './inputFocus';
import { Text } from './Text';
import { color, radius, space, touch, type } from './tokens';

type Props = TextInputProps & {
  label: string;
  hint?: string;
  /** The label, input and feedback together for scrolling a form. */
  fieldRef?: Ref<ViewInstance>;
  error?: string | null;
  /** Shown beside the label for fields the person should double-check. */
  flag?: string | null;
};

export const TextField = forwardRef<TextInputInstance, Props>(function TextField({ label, hint, fieldRef, error, flag, multiline, style, onFocus, onBlur, onPress, ...rest }, ref) {
  const [focused, setFocused] = useState(false);
  const id = useId();
  const feedback = error || hint || flag;
  const feedbackId = Platform.OS === 'web' && feedback ? id : undefined;
  const border = error ? color.danger.border : flag ? color.unverified.border : focused ? color.border.focus : color.border.subtle;
  return (
    <View ref={fieldRef} style={styles.wrap}>
      <View style={styles.labelRow}>
        <Text variant="smallStrong" tone="secondary" style={styles.label}>
          {label}
        </Text>
        {flag ? (
          <Text nativeID={error || hint ? undefined : feedbackId} variant="footnote" tone="unverified" style={styles.flag}>
            {flag}
          </Text>
        ) : null}
      </View>
      <TextInput
        ref={ref}
        accessibilityLabel={label}
        accessibilityHint={feedback ?? undefined}
        aria-describedby={feedbackId}
        aria-invalid={Platform.OS === 'web' && error ? true : undefined}
        placeholderTextColor={color.text.muted}
        selectionColor={color.action.primary}
        multiline={multiline}
        onPress={event => {
          releaseHiddenFocus(focused);
          onPress?.(event);
        }}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        style={[
          styles.input,
          multiline && styles.multiline,
          { borderColor: border, borderWidth: focused || error || flag ? 2 : 1, backgroundColor: flag ? color.unverified.bg : color.bg.surface },
          style,
          (error || focused) && { borderColor: border, borderWidth: 2 },
        ]}
        {...rest}
      />
      {error ? (
        <Text nativeID={feedbackId} variant="footnote" tone="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : hint ? (
        <Text nativeID={feedbackId} variant="footnote" tone="muted">
          {hint}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { gap: space.xs + 2 },
  labelRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.sm },
  label: { flexShrink: 1 },
  flag: { fontWeight: '700' },
  input: {
    ...type.body,
    color: color.text.primary,
    minHeight: touch.min + space.sm,
    borderRadius: radius.button,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  multiline: { minHeight: 112, textAlignVertical: 'top', paddingTop: space.md },
});
