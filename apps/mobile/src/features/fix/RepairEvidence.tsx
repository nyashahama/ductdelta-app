import { StyleSheet, View } from 'react-native';

import type { Quantity, StoredStepCard } from '@/api/schemas';
import { type SessionView } from '@/features/session/model';
import { expectedText } from '@/features/session/StepCardView';
import { formatNumber, unitLabel } from '@/features/session/units';
import { color, Icon, space, Text } from '@/ui';

export type Evidence = { card: StoredStepCard; quantity: Quantity };

export function lastRepairReading(session: SessionView): Evidence | null {
  for (const step of [...session.steps].reverse()) {
    const response = step.correctedBy ?? step.response;
    if (response?.kind === 'reading') return { card: step.card, quantity: response.quantity };
  }
  return null;
}

export function RepairEvidence({ evidence }: { evidence: Evidence }) {
  const { card, quantity } = evidence;
  const expected = card.expected;
  const matchingRange = expected?.unit === quantity.unit ? expected : null;
  const upper = (matchingRange?.value ?? 0) + (matchingRange?.tolerance ?? 0);
  const maximum = Math.max(Math.abs(quantity.value), Math.abs(upper), 1);

  return (
    <View style={styles.graph}>
      <View style={styles.legend}>
        <Text variant="bodyStrong" tone="inverse" style={styles.title}>{card.title}</Text>
        <Text variant="kicker" style={styles.detail}>{unitLabel(quantity.unit)}</Text>
      </View>
      <View style={styles.legend}>
        <Text variant="footnote" tone="inverse">Before</Text>
        <View style={styles.track}>
          <View style={[styles.bar, { width: `${Math.abs(quantity.value) / maximum * 100}%` }]} />
        </View>
        <Text variant="bodyStrong" tone="inverse">{formatNumber(quantity.value)}</Text>
      </View>
      {matchingRange ? (
        <View style={styles.legend}>
          <Icon name="information-outline" size={16} tint="#91F2D5" />
          <Text variant="footnote" style={styles.range}>{`Expected · ${expectedText(matchingRange)}`}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  graph: { borderRadius: 17, gap: space.lg, padding: space.lg, backgroundColor: color.offline.bg },
  legend: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title: { flex: 1 },
  detail: { color: '#C8D1E0' },
  track: { flex: 1, height: 11, backgroundColor: '#343E50', borderRadius: 3, overflow: 'hidden' },
  bar: { height: '100%', backgroundColor: '#FF702D', borderRadius: 3 },
  range: { color: '#91F2D5', flex: 1 },
});
