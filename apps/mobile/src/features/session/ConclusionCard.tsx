import { StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, ReduceMotion, ZoomIn } from 'react-native-reanimated';

import type { Conclusion, StoredStepCard } from '@/api/schemas';
import { Banner, color, Icon, Meter, radius, space, Text } from '@/ui';
import { percent } from '@/ui/format';

import { Citations } from './StepCardView';

export function ConclusionCard({ conclusion, card }: { conclusion: Conclusion; card: StoredStepCard | null }) {
  return (
    <Animated.View entering={FadeInDown.duration(360).springify().damping(16).reduceMotion(ReduceMotion.System)} style={styles.root} testID="conclusion">
      <View style={styles.head}>
        <Animated.View entering={ZoomIn.delay(120).duration(260).reduceMotion(ReduceMotion.System)} style={styles.badge}>
          <Icon name="check-decagram" size={30} tint={color.text.inverse} />
        </Animated.View>
        <Text variant="kicker" tone="verified">
          Likely cause
        </Text>
      </View>
      <Text variant="display" testID="conclusion-cause">
        {conclusion.cause}
      </Text>
      <View style={styles.confidence}>
        <View style={styles.flex}>
          <Meter value={conclusion.confidence} tone="verified" />
        </View>
        <Text variant="bodyStrong" tone="verified" style={styles.tabular}>
          {`${percent(conclusion.confidence)} confident`}
        </Text>
      </View>

      <View style={styles.section}>
        <Text variant="kicker" tone="secondary">
          What to do
        </Text>
        <Text variant="body" style={styles.action}>
          {conclusion.action}
        </Text>
      </View>

      {conclusion.parts && conclusion.parts.length > 0 ? (
        <View style={styles.section}>
          <Text variant="kicker" tone="secondary">
            Parts
          </Text>
          {conclusion.parts.map((part) => (
            <View key={part.part_number} style={styles.part}>
              <Icon name="package-variant-closed" size={20} tint={color.text.secondary} />
              <View style={styles.flex}>
                <Text variant="bodyStrong" style={styles.tabular}>
                  {part.part_number}
                </Text>
                <Text variant="footnote" tone="secondary">
                  {part.description}
                </Text>
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {card?.safety.length ? (
        <Banner tone="safety" title="Safety first">
          {card.safety.join('\n')}
        </Banner>
      ) : null}
      {card ? <Citations card={card} /> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { gap: space.lg, backgroundColor: color.verified.bg, borderRadius: radius.sheet, padding: space.xl },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  badge: { width: 48, height: 48, borderRadius: 24, backgroundColor: color.verified.text, alignItems: 'center', justifyContent: 'center' },
  confidence: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  flex: { flex: 1, gap: 2 },
  tabular: { fontVariant: ['tabular-nums'] },
  section: { gap: space.xs },
  action: { fontSize: 19, lineHeight: 28 },
  part: { flexDirection: 'row', gap: space.md, alignItems: 'flex-start', paddingVertical: space.xs },
});
