import { useState, type RefObject } from 'react';
import { StyleSheet, TextInput, View, type TextInputInstance } from 'react-native';

import { IconButton } from './Button';
import { Icon } from './Icon';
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
  return (
    <View style={[styles.search, focused && styles.focus]}>
      <Icon name="magnify" size={22} tint={color.text.secondary} />
      <TextInput {...props} ref={input} style={styles.input} autoCorrect={false} autoCapitalize="none"
        accessibilityLabel={label} placeholderTextColor={color.text.secondary} returnKeyType="search"
        onFocus={() => { setFocused(true); onFocus?.(); }} onBlur={() => setFocused(false)} onChangeText={onChange} />
      {!!props.value && <IconButton icon="close" label="Clear search" onPress={() => { onChange(''); input.current?.focus(); }} />}
    </View>
  );
}

const styles = StyleSheet.create({
  search: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingLeft: 13, paddingRight: 6,
    backgroundColor: color.bg.surface, borderWidth: 2, borderColor: 'transparent', borderRadius: 16, overflow: 'hidden' },
  focus: { borderColor: color.border.focus },
  input: { ...type.body, flex: 1, minWidth: 0, minHeight: 52, paddingVertical: space.sm, outlineWidth: 0, outlineColor: 'transparent', color: color.text.primary },
});
