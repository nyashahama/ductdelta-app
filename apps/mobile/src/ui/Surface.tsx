import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { StyleSheet, View, type ScrollViewInstance, type StyleProp, type ViewInstance, type ViewStyle } from 'react-native';

import { Icon, type IconName } from './Icon';
import { PressableScale } from './Pressable';
import { revealInForm } from './reveal';
import { Text, type Tone } from './Text';
import { color, radius, space, touch } from './tokens';
import { afterFormLayout } from './useNewEntry';

export function Card({
  children,
  style,
  tone = 'surface',
  onPress,
  accessibilityLabel,
  testID,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  tone?: 'surface' | 'canvas' | 'outline';
  onPress?: () => void;
  accessibilityLabel?: string;
  testID?: string;
}) {
  const look = [styles.card, tone === 'canvas' && styles.canvas, tone === 'outline' && styles.outline, style];
  if (onPress) {
    return (
      <PressableScale testID={testID} depth={0.985} accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} style={look}>
        {children}
      </PressableScale>
    );
  }
  return (
    <View testID={testID} style={look}>
      {children}
    </View>
  );
}

export type BannerTone = 'safety' | 'danger' | 'unverified' | 'verified' | 'info' | 'offline';

const bannerLooks: Record<BannerTone, { bg: string; border: string; text: Tone | 'inverse'; icon: IconName }> = {
  safety: { bg: color.safety.bg, border: color.safety.border, text: 'safety', icon: 'shield-alert-outline' },
  danger: { bg: color.danger.bg, border: color.danger.border, text: 'danger', icon: 'alert-octagon-outline' },
  unverified: { bg: color.unverified.bg, border: color.unverified.border, text: 'unverified', icon: 'alert-outline' },
  verified: { bg: color.verified.bg, border: color.verified.border, text: 'verified', icon: 'check-decagram' },
  info: { bg: color.info.bg, border: color.info.border, text: 'primary', icon: 'information-outline' },
  offline: { bg: color.offline.bg, border: color.offline.bg, text: 'inverse', icon: 'cloud-off-outline' },
};

export function Banner({
  tone,
  title,
  children,
  icon,
  action,
  revealIn,
  testID,
}: {
  tone: BannerTone;
  title?: string;
  children?: ReactNode;
  icon?: IconName;
  action?: ReactNode;
  /** Reveal a new form error once, without pinning it above the fields. */
  revealIn?: RefObject<ScrollViewInstance | null>;
  testID?: string;
}) {
  const target = useRef<ViewInstance>(null);
  useLayoutEffect(() => {
    if (revealIn) return afterFormLayout(() => revealInForm(revealIn.current, target.current, false));
  }, [revealIn]);
  const look = bannerLooks[tone];
  const fg = look.text === 'inverse' ? color.offline.text : undefined;
  return (
    <View
      ref={target}
      testID={testID}
      accessibilityRole={tone === 'danger' || tone === 'safety' ? 'alert' : undefined}
      style={[styles.banner, { backgroundColor: look.bg, borderColor: look.border }]}
    >
      <View style={styles.bannerIcon}>
        <Icon name={icon ?? look.icon} size={22} tint={fg ?? bannerIconTint[tone]} />
      </View>
      <View style={styles.bannerBody}>
        {title ? (
          <Text variant="headline" tone={look.text === 'inverse' ? 'inverse' : look.text}>
            {title}
          </Text>
        ) : null}
        {typeof children === 'string' ? (
          <Text variant="callout" tone={look.text === 'inverse' ? 'inverse' : look.text}>
            {children}
          </Text>
        ) : (
          children
        )}
        {action}
      </View>
    </View>
  );
}

const bannerIconTint: Record<BannerTone, string> = {
  safety: color.safety.border,
  danger: color.danger.text,
  unverified: color.unverified.text,
  verified: color.verified.text,
  info: color.action.primary,
  offline: color.offline.text,
};

export function Divider({ inset = 0 }: { inset?: number }) {
  return <View style={[styles.divider, { marginLeft: inset }]} />;
}

export function SectionHeader({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text variant="headline" accessibilityRole="header" style={styles.sectionTitle}>
        {title}
      </Text>
      <View style={styles.sectionRule} />
      {action}
    </View>
  );
}

export function ListRow({
  title,
  accessibilityLabel,
  subtitle,
  icon,
  trailing,
  onPress,
  expanded,
  testID,
  danger,
}: {
  title: string;
  accessibilityLabel?: string;
  subtitle?: string | null;
  icon?: IconName;
  trailing?: ReactNode;
  onPress?: () => void;
  testID?: string;
  expanded?: boolean;
  danger?: boolean;
}) {
  const content = (
    <>
      {icon ? (
        <View style={[styles.rowIcon, danger && { backgroundColor: color.danger.bg }]}>
          <Icon name={icon} size={20} tint={danger ? color.danger.text : color.action.primary} />
        </View>
      ) : null}
      <View style={styles.rowText}>
        <Text variant="bodyStrong" tone={danger ? 'danger' : 'primary'}>
          {title}
        </Text>
        {subtitle ? (
          <Text variant="subhead" tone="secondary">
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing ?? (onPress ? <Icon name="chevron-right" size={22} tint={color.text.muted} /> : null)}
    </>
  );
  if (!onPress) {
    return (
      <View testID={testID} style={styles.row}>
        {content}
      </View>
    );
  }
  return (
    <PressableScale testID={testID} depth={0.985} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title} aria-expanded={expanded} onPress={onPress} style={styles.row}>
      {content}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: color.bg.surface, borderRadius: radius.card, padding: space.lg },
  canvas: { backgroundColor: color.bg.canvas },
  outline: { backgroundColor: color.bg.canvas, borderWidth: 1, borderColor: color.border.subtle },
  banner: { flexDirection: 'row', gap: space.md, borderRadius: radius.card, borderWidth: 1.5, padding: space.lg },
  bannerIcon: { paddingTop: 1 },
  bannerBody: { flex: 1, gap: space.xs },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: color.border.subtle },
  section: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingTop: space.lg, minHeight: 32 },
  sectionTitle: { flexShrink: 1 },
  sectionRule: { flex: 1, height: 1, backgroundColor: color.border.subtle },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: touch.primary, paddingVertical: space.sm },
  rowIcon: { width: 36, height: 36, borderRadius: 10, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  rowText: { flex: 1, gap: 2 },
});
