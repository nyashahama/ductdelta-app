import { ActivityIndicator, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { haptics } from './haptics';
import { Icon, type IconName } from './Icon';
import { PressableScale } from './Pressable';
import { Text } from './Text';
import { color, radius, space, touch } from './tokens';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'quiet';

type Props = {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  size?: 'regular' | 'large';
  icon?: IconName;
  iconRight?: IconName;
  loading?: boolean;
  disabled?: boolean;
  block?: boolean;
  accessibilityHint?: string;
  /** "tab" for a segment of a SegmentedControl; `selected` then marks the current one. */
  role?: 'button' | 'tab';
  selected?: boolean;
  expanded?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
};

const looks: Record<ButtonVariant, { bg: string; fg: string; border?: string }> = {
  primary: { bg: color.action.primary, fg: color.action.onPrimary },
  secondary: { bg: color.action.secondaryBg, fg: color.action.onSecondary },
  ghost: { bg: 'transparent', fg: color.text.link, border: color.border.subtle },
  danger: { bg: color.danger.solid, fg: color.text.inverse },
  quiet: { bg: 'transparent', fg: color.text.link },
};

export function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'regular',
  icon,
  iconRight,
  loading,
  disabled,
  block,
  accessibilityHint,
  role = 'button',
  selected,
  expanded,
  testID,
  style,
}: Props) {
  const look: (typeof looks)[ButtonVariant] = disabled && !loading
    ? { bg: color.bg.sunken, fg: color.text.muted }
    : looks[variant];
  const inactive = disabled || loading;
  return (
    <PressableScale
      testID={testID}
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!inactive, busy: !!loading, selected }}
      aria-expanded={expanded}
      disabled={inactive}
      onPress={() => {
        if (variant === 'primary' || variant === 'danger') {
          haptics.press();
        } else {
          haptics.tap();
        }
        onPress();
      }}
      hitSlop={size === 'regular' ? 4 : 0}
      style={[
        styles.base,
        {
          minHeight: size === 'large' ? touch.primary : touch.min,
          backgroundColor: look.bg,
          borderColor: look.border ?? 'transparent',
          borderWidth: look.border ? 1.5 : 0,
          paddingHorizontal: variant === 'quiet' ? space.sm : space.xl,
        },
        block && styles.block,
        style,
      ]}
    >
      <View style={[styles.row, !!iconRight && block && styles.spread, loading && styles.hidden]}>
        {icon ? <Icon name={icon} size={22} tint={look.fg} /> : null}
        <Text chrome variant={size === 'large' ? 'headline' : 'bodyStrong'} style={{ color: look.fg, flexShrink: 1 }} align="center">
          {label}
        </Text>
        {iconRight ? <Icon name={iconRight} size={22} tint={look.fg} /> : null}
      </View>
      {loading ? (
        <View style={[StyleSheet.absoluteFill, styles.icon]}>
          <ActivityIndicator color={look.fg} />
        </View>
      ) : null}
    </PressableScale>
  );
}

/** A round icon-only control, at least 48 dp. */
export function IconButton({
  icon,
  label,
  onPress,
  tone = 'plain',
  size = touch.min,
  disabled = false,
  testID,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  tone?: 'plain' | 'filled' | 'tinted' | 'inverse';
  size?: number;
  disabled?: boolean;
  testID?: string;
}) {
  const bg = { plain: 'transparent', filled: color.action.primary, tinted: color.action.secondaryBg, inverse: 'rgba(0,0,0,0.45)' }[tone];
  const fg = { plain: color.text.primary, filled: color.action.onPrimary, tinted: color.action.onSecondary, inverse: color.text.inverse }[tone];
  return (
    <PressableScale
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      accessibilityState={{ disabled }}
      hitSlop={6}
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      style={[styles.icon, { opacity: disabled ? 0.5 : 1, width: Math.max(size, touch.min), height: Math.max(size, touch.min), borderRadius: Math.max(size, touch.min) / 2, backgroundColor: bg }]}
    >
      <Icon name={icon} size={Math.round(size * 0.5)} tint={fg} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: { borderRadius: radius.button, alignItems: 'center', justifyContent: 'center', paddingVertical: space.sm },
  block: { alignSelf: 'stretch' },
  hidden: { opacity: 0 },
  spread: { alignSelf: 'stretch', justifyContent: 'space-between' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  icon: { alignItems: 'center', justifyContent: 'center' },
});
