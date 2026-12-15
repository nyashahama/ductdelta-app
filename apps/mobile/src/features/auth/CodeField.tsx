import { useState } from 'react';
import { Platform, StyleSheet, TextInput, View } from 'react-native';

import { signInText } from '@/messages';
import { color, Text } from '@/ui';
import { releaseHiddenFocus } from '@/ui/inputFocus';

/** A single accessible field retains native paste, autofill and keyboard behavior. */
export function CodeField({ value, busy, error, onChange }: {
  value: string; busy: boolean; error: boolean; onChange: (value: string) => void;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.row}>
      {Array.from({ length: 6 }, (_, i) => (
        <View key={i} style={[styles.cell, focused && value.length === i && styles.focus, error && styles.error]}
          aria-hidden pointerEvents="none">
          <Text variant="title2" chrome>{value[i] ?? ''}</Text>
        </View>
      ))}
      <TextInput
        accessibilityLabel={signInText.codeLabel} testID="code" value={value}
        onChangeText={v => onChange(v.replace(/\D/g, '').slice(0, 6))}
        inputMode="numeric" keyboardType="number-pad" autoFocus caretHidden
        autoComplete={Platform.OS === 'android' ? 'sms-otp' : 'one-time-code'} textContentType="oneTimeCode"
        selectTextOnFocus autoCorrect={false} editable={!busy}
        onPress={() => releaseHiddenFocus(focused)}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        style={styles.field}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 7, minHeight: 64 },
  cell: { flex: 1, backgroundColor: color.bg.surface, borderRadius: 13, borderWidth: 1, borderColor: color.border.subtle, justifyContent: 'center', alignItems: 'center' },
  focus: { borderColor: color.border.focus, borderWidth: 2 },
  error: { borderColor: color.danger.border },
  field: { ...StyleSheet.absoluteFill, fontSize: 24, color: 'transparent', backgroundColor: 'transparent', opacity: 0.01 },
});
