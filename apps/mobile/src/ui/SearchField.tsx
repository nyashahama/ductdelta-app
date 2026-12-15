import { useState, type RefObject } from 'react';
import { ActivityIndicator, StyleSheet, TextInput, View, type TextInputInstance } from 'react-native';

import { commonText } from '@/messages';

import { IconButton } from './Button';
import { Icon } from './Icon';
import { releaseHiddenFocus } from './inputFocus';
import { Text, type TextProps } from './Text';
import { color, space, type } from './tokens';

type Props = {
  input: RefObject<TextInputInstance | null>;
  label: string;
  testID: string;
  placeholder: string;
  value: string;
  autoFocus?: boolean;
  maxLength?: number;
  onFocus?: () => void;
  onChange: (value: string) => void;
};

export function SearchField({ input, label, onFocus, onChange, ...props }: Props) {
  const [focused, setFocused] = useState(false);

  function clearSearch() {
    onChange('');
    releaseHiddenFocus(focused);
    input.current?.focus();
  }

  return (
    <View style={[styles.search, focused && styles.focus]}>
      <Icon name="magnify" size={22} tint={color.text.secondary} />
      <TextInput {...props} ref={input} style={styles.input} autoCorrect={false} autoCapitalize="none"
        accessibilityLabel={label} placeholderTextColor={color.text.secondary} returnKeyType="search"
        onPress={() => releaseHiddenFocus(focused)}
        onFocus={() => { setFocused(true); onFocus?.(); }} onBlur={() => setFocused(false)} onChangeText={onChange} />
      {!!props.value && <IconButton icon="close" label={commonText.clearSearch} onPress={clearSearch} />}
    </View>
  );
}

/** Keep the first match under the same finger when the online reply arrives. */
export function ResultsHeading({ title, checking, variant, tone }: Pick<TextProps, 'variant' | 'tone'> & {
  title: string; checking: boolean;
}) {
  return (
    <View style={styles.heading}>
      <Text variant={variant} tone={tone} accessibilityRole="header" style={styles.title}>{title}</Text>
      {checking && <ActivityIndicator size="small" color={color.action.primary}
        accessibilityRole="progressbar" accessibilityLabel={commonText.checkingForUpdates} />}
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 20 },
  title: { flex: 1 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingLeft: 13, paddingRight: 6,
    backgroundColor: color.bg.surface, borderWidth: 2, borderColor: 'transparent', borderRadius: 16, overflow: 'hidden' },
  focus: { borderColor: color.border.focus },
  input: { ...type.body, flex: 1, minWidth: 0, minHeight: 52, paddingVertical: space.sm, outlineWidth: 0, outlineColor: 'transparent', color: color.text.primary },
});
