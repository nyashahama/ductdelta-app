import { createContext, useContext, useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View, type DimensionValue } from 'react-native';
import Animated, {
  FadeIn,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import { commonText } from '@/messages';

import { Button } from './Button';
import { haptics } from './haptics';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';
import { color, radius, shadow, space } from './tokens';

export function EmptyState({
  compact,
  icon,
  title,
  message,
  actionLabel,
  onAction,
  testID,
}: {
  compact?: boolean;
  icon: IconName;
  title: string;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
  testID?: string;
}) {
  return (
    <Animated.View entering={FadeIn.duration(220)} style={[styles.empty, compact && styles.emptyCompact]} testID={testID}>
      <View style={styles.emptyIcon}>
        <Icon name={icon} size={36} tint={color.action.primary} />
      </View>
      <Text variant="title3" align="center">
        {title}
      </Text>
      {message ? (
        <Text variant="callout" tone="secondary" align="center">
          {message}
        </Text>
      ) : null}
      {actionLabel && onAction ? <Button label={actionLabel} onPress={onAction} style={styles.emptyAction} /> : null}
    </Animated.View>
  );
}

export function Loading({ label }: { label?: string }) {
  return (
    <View style={styles.loading} accessible accessibilityRole="progressbar" accessibilityLabel={label ?? commonText.loading}>
      <ActivityIndicator color={color.action.primary} size="large" aria-hidden />
      {label ? (
        <Text variant="callout" tone="secondary">
          {label}
        </Text>
      ) : null}
    </View>
  );
}

/** A shimmering placeholder block shown while content loads. */
export function Skeleton({ width = '100%', height = 16, radiusSize = 8 }: { width?: DimensionValue; height?: number; radiusSize?: number }) {
  const reduceMotion = useReducedMotion();
  const pulse = useSharedValue(0.55);
  useEffect(() => {
    if (!reduceMotion) {
      pulse.set(withRepeat(withTiming(1, { duration: 750 }), -1, true));
    }
  }, [pulse, reduceMotion]);
  const style = useAnimatedStyle(() => ({ opacity: pulse.value }));
  return <Animated.View style={[{ width, height, borderRadius: radiusSize, backgroundColor: color.bg.sunken }, style]} />;
}

/** A horizontal meter for likelihood and confidence values from 0 to 1. */
/** A likelihood or confidence bar. `label` names what it measures for screen readers. */
export function Meter({ value, label, tone = 'brand' }: { value: number; label: string; tone?: 'brand' | 'unverified' | 'verified' }) {
  const fill = { brand: color.action.primary, unverified: color.unverified.border, verified: color.verified.border }[tone];
  const clamped = Math.max(0, Math.min(1, value));
  return (
    <View style={styles.meter} accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: Math.round(clamped * 100) }}>
      <View style={[styles.meterFill, { width: `${clamped * 100}%`, backgroundColor: fill }]} />
    </View>
  );
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  testID,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  testID?: string;
}) {
  return (
    <View style={styles.segmented} accessibilityRole="tablist" testID={testID}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <View key={option.value} style={styles.segmentSlot}>
            <Button
              label={option.label}
              role="tab"
              selected={selected}
              variant={selected ? 'primary' : 'quiet'}
              onPress={() => {
                if (!selected) {
                  haptics.tap();
                  onChange(option.value);
                }
              }}
              style={[styles.segment, selected ? styles.segmentSelected : null]}
              testID={testID ? `${testID}-${option.value}` : undefined}
            />
          </View>
        );
      })}
    </View>
  );
}

export type ToastTone = 'success' | 'info' | 'warning';
export type ToastDestination = 'current' | 'next';
export const ToastContext = createContext<(message: string, tone?: ToastTone, destination?: ToastDestination) => void>(() => undefined);

export function useToast() {
  return useContext(ToastContext);
}

const styles = StyleSheet.create({
  empty: { alignItems: 'center', gap: space.sm, paddingVertical: space.huge, paddingHorizontal: space.xl },
  emptyCompact: { paddingVertical: space.md },
  emptyIcon: {
    width: 72,
    height: 72,
    borderRadius: 24,
    backgroundColor: color.action.secondaryBg,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.sm,
  },
  emptyAction: { marginTop: space.md },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md, padding: space.xxl },
  meter: { height: 8, borderRadius: 4, backgroundColor: color.bg.sunken, overflow: 'hidden' },
  meterFill: { height: '100%', borderRadius: 4 },
  segmented: { flexDirection: 'row', backgroundColor: color.bg.surface, borderRadius: radius.button + 4, padding: 4, gap: 4 },
  segmentSlot: { flex: 1 },
  segment: { borderRadius: radius.button },
  segmentSelected: { ...shadow.raised },
});
