import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View, type TextInputInstance } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';

import { color, radius, space, Text } from '@/ui';

export const codeLength = 6;

/**
 * Six boxes over one hidden field, so the OS can autofill the code from the
 * email (iOS) or SMS retriever (Android) and paste works in one go.
 */
export function CodeInput({
  value,
  onChange,
  onComplete,
  error,
  shakeKey,
  testID,
}: {
  value: string;
  onChange: (code: string) => void;
  onComplete: (code: string) => void;
  error?: boolean;
  shakeKey?: number;
  testID?: string;
}) {
  const input = useRef<TextInputInstance>(null);
  const [focused, setFocused] = useState(true);
  const shake = useSharedValue(0);
  useEffect(() => {
    if (!shakeKey) {
      return;
    }
    shake.set(
      withSequence(
        withTiming(-10, { duration: 50 }),
        withTiming(10, { duration: 50 }),
        withTiming(-6, { duration: 50 }),
        withTiming(6, { duration: 50 }),
        withTiming(0, { duration: 50 }),
      ),
    );
  }, [shakeKey, shake]);
  const shaking = useAnimatedStyle(() => ({ transform: [{ translateX: shake.value }] }));

  return (
    <Pressable onPress={() => input.current?.focus()} accessible={false}>
      <Animated.View style={[styles.row, shaking]}>
        {Array.from({ length: codeLength }, (_, i) => {
          const digit = value[i] ?? '';
          const active = focused && (i === value.length || (i === codeLength - 1 && value.length === codeLength));
          return (
            <View
              key={i}
              style={[
                styles.box,
                digit ? styles.filled : null,
                active ? styles.active : null,
                error ? styles.error : null,
              ]}
            >
              <Text variant="title1" style={styles.digit}>
                {digit}
              </Text>
            </View>
          );
        })}
      </Animated.View>
      <TextInput
        ref={input}
        testID={testID}
        value={value}
        autoFocus
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChangeText={(text) => {
          const code = text.replace(/\D/g, '').slice(0, codeLength);
          onChange(code);
          if (code.length === codeLength) {
            onComplete(code);
          }
        }}
        keyboardType="number-pad"
        inputMode="numeric"
        textContentType="oneTimeCode"
        autoComplete={Platform.OS === 'android' ? 'sms-otp' : 'one-time-code'}
        maxLength={codeLength}
        accessibilityLabel="Six-digit code"
        caretHidden
        style={styles.hidden}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: space.sm, justifyContent: 'space-between' },
  box: {
    flex: 1,
    aspectRatio: 0.82,
    maxWidth: 58,
    borderRadius: radius.button,
    borderWidth: 1.5,
    borderColor: color.border.strong,
    backgroundColor: color.bg.canvas,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filled: { backgroundColor: color.bg.surface },
  active: { borderColor: color.border.focus, borderWidth: 2.5 },
  error: { borderColor: color.danger.border, backgroundColor: color.danger.bg },
  digit: { fontVariant: ['tabular-nums'] },
  hidden: { position: 'absolute', width: '100%', height: '100%', opacity: 0.011, color: 'transparent' },
});
