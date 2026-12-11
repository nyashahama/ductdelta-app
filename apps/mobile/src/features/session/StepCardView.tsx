import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, ReduceMotion } from 'react-native-reanimated';

import type { Citation, StoredStepCard } from '@/api/schemas';
import { Banner, color, Icon, PressableScale, radius, space, Text, touch, type IconName } from '@/ui';

import { formatNumber, unitLabel } from './units';

export const stepKindLook: Record<StoredStepCard['kind'], { label: string; icon: IconName }> = {
  test: { label: 'Measure', icon: 'gauge' },
  inspect: { label: 'Inspect', icon: 'eye-outline' },
  ask: { label: 'Question', icon: 'comment-question-outline' },
  conclude: { label: 'Conclusion', icon: 'flag-checkered' },
};

export function expectedText(expected: NonNullable<StoredStepCard['expected']>): string {
  const tolerance = expected.tolerance !== undefined ? ` ± ${formatNumber(expected.tolerance)}` : '';
  return `${formatNumber(expected.value)}${tolerance} ${unitLabel(expected.unit)}`;
}

function citationLabel(citation: Citation): string {
  return citation.label ?? (citation.source === 'page' ? 'Manual page' : 'Past fix');
}

export function openCitation(citation: Citation) {
  if (citation.source === 'page') {
    router.push({ pathname: '/page/[id]', params: { id: citation.id } });
  } else {
    router.push({ pathname: '/fix/[id]', params: { id: citation.id } });
  }
}

/** A citation opens the actual page or fix, including when viewed from a draft. */
export function Citations({ card, compact = false }: { card: StoredStepCard; compact?: boolean }) {
  if (card.citations.length === 0) {
    return compact ? null : (
      <View style={styles.sourceRow}>
        <Icon name="book-off-outline" size={18} tint={color.unverified.text} />
        <Text variant="footnote" tone="unverified" style={styles.flex}>No manual page backs this step.</Text>
      </View>
    );
  }
  return (
    <View>
      {card.citations.map((citation, index) => {
        const verified = citation.verified !== false && !card.unverified_claims;
        const label = citationLabel(citation) + (verified ? '' : ' · not confirmed');
        return (
          <PressableScale
            key={`${citation.id}-${index}`}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint={citation.claim}
            onPress={() => openCitation(citation)}
            style={styles.sourceRow}
            testID={compact ? `reading-source-${index}` : undefined}
          >
            <Icon name={citation.source === 'page' ? 'book-open-page-variant-outline' : 'clipboard-text-outline'} size={20} tint={verified ? color.action.primary : color.unverified.text} />
            <View style={styles.sourceText}>
              <Text variant="subhead" tone={verified ? 'action' : 'unverified'}>{label}</Text>
              {!compact && citation.claim ? <Text variant="callout" tone="secondary">{citation.claim}</Text> : null}
            </View>
            <Icon name="chevron-right" size={18} tint={color.text.muted} />
          </PressableScale>
        );
      })}
    </View>
  );
}

/** Lockout and PPE lines. They lead every card that has them (design/17-mobile.md §6). */
export function SafetyNote({ card }: { card: Pick<StoredStepCard, 'safety' | 'safety_added_by_server'> }) {
  if (card.safety.length === 0) {
    return null;
  }
  return (
    <View style={styles.safety} accessibilityRole="alert" testID="safety">
      <View style={styles.safetyHeading}>
        <Icon name="shield-alert-outline" size={22} tint={color.safety.text} />
        <Text variant="headline" tone="safety">Safety first</Text>
      </View>
      <View style={styles.safetyList}>
        {card.safety.map((line) => {
          // "Electrical hazard: use LOTO…": the hazard is what the eye looks for.
          const split = /^([^:]{3,40}):\s+([\s\S]+)$/.exec(line);
          return (
            <View key={line} style={styles.safetyRow}>
              <Text variant="bodyStrong" tone="safety">
                •
              </Text>
              <Text variant="body" tone="safety" style={styles.flex}>
                {split ? (
                  <>
                    <Text variant="bodyStrong" tone="safety">{`${split[1]}: `}</Text>
                    {split[2]}
                  </>
                ) : (
                  line
                )}
              </Text>
            </View>
          );
        })}
        {card.safety_added_by_server ? (
          <Text variant="footnote" tone="safety">
            Added by DuctDelta’s safety check.
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export function StepCardView({ card }: { card: StoredStepCard }) {
  const look = stepKindLook[card.kind];
  return (
    <Animated.View key={card.seq} entering={FadeInDown.duration(320).springify().damping(18).reduceMotion(ReduceMotion.System)} style={styles.card} testID="step-card">
      <SafetyNote card={card} />

      <View style={styles.kicker}>
        <View style={styles.kickerIcon}>
          <Icon name={look.icon} size={16} tint={color.action.onSecondary} />
        </View>
        <Text variant="kicker" tone="action" accessibilityRole="header">
          {`Step ${card.step_number} · ${look.label}`}
        </Text>
      </View>
      <Text variant="title1" testID="step-title">
        {card.title}
      </Text>
      <Text variant="body" style={styles.instruction}>
        {card.instruction}
      </Text>

      {card.expected ? (
        <View style={styles.expected} accessibilityLabel={`Expected ${expectedText(card.expected)}`}>
          <Icon name="target" size={22} tint={color.action.primary} />
          <Text variant="callout" tone="secondary">
            Expected
          </Text>
          <Text variant="headline" style={styles.tabular}>
            {expectedText(card.expected)}
          </Text>
        </View>
      ) : null}

      {card.unverified_claims ? (
        <Banner tone="unverified" title="Check before you act">
          Part of this step is not confirmed by the manuals on file.
        </Banner>
      ) : null}
      {card.escalation ? (
        <Banner tone="info" icon="account-hard-hat-outline" title="Consider escalating">
          This may need a senior technician or the manufacturer’s support line.
        </Banner>
      ) : null}

      <Citations card={card} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.md },
  safety: { backgroundColor: color.safety.bg, borderLeftWidth: 4, borderLeftColor: color.safety.border, borderRadius: radius.sm, padding: space.md, gap: space.sm },
  safetyHeading: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  safetyList: { gap: space.sm },
  safetyRow: { flexDirection: 'row', gap: space.sm },
  flex: { flex: 1 },
  kicker: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.xs },
  kickerIcon: { width: 28, height: 28, borderRadius: 8, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  instruction: { fontSize: 19, lineHeight: 28 },
  expected: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.sm,
    alignSelf: 'flex-start',
    backgroundColor: color.bg.surface,
    borderRadius: radius.button,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  tabular: { fontVariant: ['tabular-nums'] },
  sourceRow: { flexDirection: 'row', gap: space.md, alignItems: 'center', minHeight: touch.min, paddingVertical: space.xs, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.border.subtle },
  sourceText: { flex: 1, gap: space.xs },
});
