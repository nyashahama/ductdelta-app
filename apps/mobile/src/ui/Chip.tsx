import { StyleSheet, View } from 'react-native';

import { haptics } from './haptics';
import { Icon, type IconName } from './Icon';
import { PressableScale } from './Pressable';
import { Text } from './Text';
import { color, radius, space, touch } from './tokens';

export type ChipTone = 'neutral' | 'brand' | 'verified' | 'unverified' | 'danger' | 'safety' | 'dark';

const looks: Record<ChipTone, { bg: string; fg: string; border: string }> = {
  neutral: { bg: color.bg.sunken, fg: color.text.secondary, border: color.bg.sunken },
  brand: { bg: color.action.secondaryBg, fg: color.action.onSecondary, border: color.action.secondaryBg },
  verified: { bg: color.verified.bg, fg: color.verified.text, border: color.verified.bg },
  unverified: { bg: color.unverified.bg, fg: color.unverified.text, border: color.unverified.border },
  danger: { bg: color.danger.bg, fg: color.danger.text, border: color.danger.bg },
  safety: { bg: color.safety.bg, fg: color.safety.text, border: color.safety.border },
  dark: { bg: color.offline.bg, fg: color.offline.text, border: color.offline.bg },
};

/** A small status label. Not interactive. */
export function Tag({ label, tone = 'neutral', icon, dashed, multiline }: { label: string; tone?: ChipTone; icon?: IconName; dashed?: boolean; multiline?: boolean }) {
  const look = looks[tone];
  return (
    <View style={[styles.tag, multiline && styles.wrappingTag, { backgroundColor: look.bg, borderColor: look.border, borderStyle: dashed ? 'dashed' : 'solid' }]}>
      {icon ? <Icon name={icon} size={15} tint={look.fg} /> : null}
      <Text chrome variant="footnote" style={{ color: look.fg, fontWeight: '700', flexShrink: 1 }} numberOfLines={multiline ? undefined : 1}>
        {label}
      </Text>
    </View>
  );
}

/** A selectable pill, at least 48 dp tall for gloved fingers. */
export function Chip({
  label,
  selected,
  onPress,
  icon,
  tone = 'brand',
  dashed,
  testID,
  accessibilityHint,
}: {
  label: string;
  selected?: boolean;
  onPress: () => void;
  icon?: IconName;
  tone?: ChipTone;
  dashed?: boolean;
  testID?: string;
  accessibilityHint?: string;
}) {
  const look = looks[tone];
  const bg = selected ? color.action.primary : look.bg;
  const fg = selected ? color.action.onPrimary : look.fg;
  return (
    <PressableScale
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected }}
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      style={[styles.chip, { backgroundColor: bg, borderColor: selected ? bg : look.border, borderStyle: dashed ? 'dashed' : 'solid' }]}
    >
      {icon ? <Icon name={icon} size={18} tint={fg} /> : null}
      <Text chrome variant="subhead" style={{ color: fg, fontWeight: '700' }} numberOfLines={1}>
        {label}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    alignSelf: 'flex-start',
    borderRadius: radius.pill,
    borderWidth: 1,
    paddingHorizontal: space.sm + 2,
    paddingVertical: 3,
  },
  wrappingTag: { maxWidth: '100%', borderRadius: radius.button },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs + 2,
    minHeight: touch.min,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    paddingHorizontal: space.lg,
  },
});
