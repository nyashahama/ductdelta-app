import { StyleSheet, View } from 'react-native';

import type { Quantity, StoredStepCard } from '@/api/schemas';
import type { SessionView } from '@/features/session/model';
import { rangeText } from '@/features/session/ReadingInstrument';
import { compareToExpected, readingIn, readingInputText, unitLabel } from '@/features/session/units';
import { color, Icon, palette, Text } from '@/ui';

import { readRecheck } from './recheck';

export type Evidence = { card: StoredStepCard; quantity: Quantity };

export function lastRepairReading(session: SessionView): Evidence | null {
  for (const step of [...session.steps].reverse()) {
    const response = step.correctedBy ?? step.response;
    if (response?.kind === 'reading') return { card: step.card, quantity: response.quantity };
  }
  return null;
}

export function RepairEvidence({ evidence, notes }: { evidence: Evidence; notes?: string | null }) {
  const { card, quantity } = evidence;
  const range = card.expected && readingIn(quantity, card.expected.unit) !== null ? card.expected : null;
  const after = readRecheck(notes, card.seq, quantity);
  const upper = range ? readingIn({ unit: range.unit, value: range.value + (range.tolerance ?? 0) }, quantity.unit) ?? 0 : 0;
  const max = Math.max(Math.abs(quantity.value), Math.abs(upper), Math.abs(after ?? 0), 0.001);
  const state = after === null ? null : compareToExpected(after, quantity.unit, range);
  const status = state === 'within' ? 'Within range' : state === 'below' ? 'Below range' : state === 'above' ? 'Above range' : 'Expected';
  const positive = state === 'within';
  const signed = quantity.value < 0 || (after !== null && after < 0);
  return (
    <View style={styles.graph} testID="repair-evidence">
      <View style={styles.legend}>
        <Text variant="bodyStrong" tone="inverse" style={styles.title}>{card.title}</Text>
        <Text variant="smallStrong" style={styles.detail}>{unitLabel(quantity.unit)}</Text>
      </View>
      {[quantity.value, after].map((value, index) => {
        if (value === null) return null;
        const length = Math.abs(value) / max * (signed ? 50 : 100);
        return (
          <View style={styles.legend} key={index}>
            <Text variant="subhead" tone="inverse" style={styles.label}>{index ? 'After' : 'Before'}</Text>
            <View style={styles.track}>
              <View style={[styles.bar, { left: signed ? `${value < 0 ? 50 - length : 50}%` : 0,
                width: `${length}%`, backgroundColor: !index || (state && !positive) ? palette.orange : palette.aqua }]} />
            </View>
            <Text variant="bodyStrong" align="right" tone="inverse" style={styles.amount}>{readingInputText(value)}</Text>
          </View>
        );
      })}
      {range && <View style={styles.legend}>
        <Icon name={positive ? 'check' : 'information-outline'} size={17} tint={positive ? palette.aqua : palette.white} />
        <Text variant="footnote" style={[styles.title, { color: positive ? palette.aqua : palette.white }]}>{status}   ·   {rangeText(range)}</Text>
      </View>}
    </View>
  );
}

const styles = StyleSheet.create({
  graph: { borderRadius: 17, gap: 14, padding: 16, backgroundColor: color.offline.bg },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1 },
  detail: { color: palette.blue200 },
  label: { minWidth: 48 },
  amount: { minWidth: 45, maxWidth: '45%' },
  track: { flex: 1, height: 11, backgroundColor: '#343E50', borderRadius: 3, overflow: 'hidden' },
  bar: { height: '100%', borderRadius: 3 },
});
