import { StyleSheet, View } from 'react-native';

import type { Quantity, StoredStepCard } from '@/api/schemas';
import type { SessionView } from '@/features/session/model';
import { rangeText } from '@/features/session/ReadingInstrument';
import { compareToExpected, expectedIn, readingInputText, unitLabel } from '@/features/session/units';
import { readingText } from '@/messages';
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
  const range = card.expected && expectedIn(card.expected, quantity.unit);
  const after = readRecheck(notes, card, quantity);
  const upper = range ? range.value + (range.tolerance ?? 0) : 0;
  const max = Math.max(Math.abs(quantity.value), Math.abs(upper), Math.abs(after ?? 0), 0.001);
  const state = after === null ? null : compareToExpected(after, quantity.unit, card.expected);
  const status = state === 'within' ? readingText.within : state === 'below' ? readingText.below : state === 'above' ? readingText.above : readingText.expected;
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
          <View style={styles.measurement} key={index}>
            <View style={styles.reading}>
              <Text variant="subhead" tone="inverse">{index ? readingText.after : readingText.before}</Text>
              <Text variant="bodyStrong" align="right" tone="inverse">{readingInputText(value)}</Text>
            </View>
            <View style={styles.track} testID={index ? 'reading-track-after' : 'reading-track-before'}>
              <View style={[styles.bar, { left: signed ? `${value < 0 ? 50 - length : 50}%` : 0,
                width: `${length}%`, backgroundColor: !index || (state && !positive) ? palette.orange : palette.aqua }]} />
              {signed && <View style={styles.origin} />}
            </View>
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
  measurement: { gap: 5 },
  reading: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 8 },
  origin: { position: 'absolute', left: '50%', height: '100%', width: 1, backgroundColor: palette.white },
  track: { height: 11, backgroundColor: '#343E50', borderRadius: 3, overflow: 'hidden' },
  bar: { height: '100%', borderRadius: 3 },
});
