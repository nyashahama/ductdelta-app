import { StyleSheet, useWindowDimensions, View } from 'react-native';

import type { Quantity, StoredStepCard } from '@/api/schemas';
import { useSignedIn } from '@/auth/session';
import { draftText, readingText } from '@/messages';
import { color, Icon, Text } from '@/ui';

import { expectedIn, formatNumber, gaugeMark, preferredUnit, readingGauge, readingInputText, unitLabel } from './units';

const dial = {
  aqua: '#91F5D0',
  ghost: '#C6D0E2',
  dim: '#343E50',
  steel: '#CAD7F1',
  orange: '#FF6B29',
};

/** Reserve space for the unit. Tracking must shrink with the numerals,
 * or a long series of zeroes runs together. */
export function readoutStyle(value: string, space: number, maxSize: number, fontScale: number) {
  const fit = space / Math.max(1, value.length * 0.67);
  const fontSize = Math.min(maxSize, Math.max(14, fit) / fontScale);
  return { fontSize, letterSpacing: -fontSize * 0.035 };
}

export function rangeText(expected: NonNullable<StoredStepCard['expected']>) {
  const range = expected.tolerance === undefined
    ? formatNumber(expected.value)
    : `${formatNumber(expected.value - expected.tolerance)}–${formatNumber(expected.value + expected.tolerance)}`;
  return `${range} ${unitLabel(expected.unit)}`;
}

function CompactScale({ gauge }: { gauge: NonNullable<ReturnType<typeof readingGauge>> }) {
  const [start, end] = gauge.expectedBand;
  const { marker, outside, minimum, maximum } = gauge;
  return (
    <View aria-hidden style={{ paddingHorizontal: 8 }}>
      <View style={styles.rail}>
        {Array.from({ length: 81 }, (_, i) => (
          <View key={i} style={{
            width: 2, height: i % 16 === 0 ? 26 : i % 4 === 0 ? 20 : 14,
            backgroundColor: i / 80 >= start && i / 80 <= end ? dial.aqua : dial.steel,
          }} />
        ))}
        {marker !== null && <View style={[styles.pointer, { left: `${marker * 100}%`, backgroundColor: outside ? dial.orange : dial.aqua }]} />}
      </View>
      <View style={styles.meta}>
        {Array.from({ length: 6 }, (_, i) => (
          <Text key={i} maxFontSizeMultiplier={1} variant="footnote" style={styles.light}>
            {gaugeMark(minimum + (maximum - minimum) * i / 5)}
          </Text>
        ))}
      </View>
    </View>
  );
}

export function ReadingInstrument({ card, reading, draft, saved, previous }: {
  card: StoredStepCard;
  reading: Quantity | null;
  draft?: { text: string; unit: Quantity['unit'] } | null;
  saved: boolean;
  previous?: string;
}) {
  const { width, height, fontScale } = useWindowDimensions();
  const compact = width <= 340 || height < 720 || fontScale > 1.3;
  const size = Math.min(354, width - 40);
  const scale = size / 354;
  const { tenant } = useSignedIn();
  const target = card.expected && preferredUnit(card.expected.unit, tenant.unit_system);
  const unit = draft?.unit ?? reading?.unit;
  const gauge = readingGauge(card.expected, reading, unit ?? target ?? undefined);
  const point = (fraction: number, radius: number) => {
    const angle = Math.PI * (1 + fraction);
    return { x: size / 2 + Math.cos(angle) * radius * scale, y: (188 + Math.sin(angle) * radius) * scale };
  };
  const marker = gauge && gauge.marker !== null ? point(gauge.marker, 173) : null;
  const value = draft?.text ?? (reading ? readingInputText(reading.value) : '—');
  const unitSpace = unit ? 12 * unitLabel(unit).length * fontScale + 12 : 0;
  const status = previous ? readingText.was(previous) : saved ? draftText.savedShort : null;

  return (
    <View style={[styles.root, compact && styles.compact]} testID="step-card">
      <View style={styles.meta}>
        <Text style={styles.code} chrome>{readingText.testCode(card.step_number)}</Text>
        {status ? <View style={[styles.inline, { maxWidth: '100%' }]}><Icon name="check-all" tint={dial.aqua} size={18} /><Text variant="subhead" style={styles.status}>{status}</Text></View> : null}
      </View>
      <Text variant="title1" align="center" tone="inverse" accessibilityRole="header" testID="step-title" style={[styles.title, compact && { fontSize: 24, lineHeight: 29 }]}>{card.title}</Text>
      {compact ? <>
        <View style={[styles.inline, { justifyContent: 'center' }]}>
          <Text variant="display2" tone="inverse" testID="instrument-value" numberOfLines={1} adjustsFontSizeToFit
            style={[styles.value, readoutStyle(value, width - 32 - unitSpace, 60, fontScale)]}>{value}</Text>
          {unit && <Text variant="headline" style={styles.light}>{unitLabel(unit)}</Text>}
        </View>
        {gauge && <CompactScale gauge={gauge} />}
        {gauge?.status && <Text variant="smallStrong" tone="inverse" align="center">{gauge.status}</Text>}
      </> : <View style={{ width: size, height: (gauge ? 218 : 104) * scale, alignSelf: 'center' }}>
        {gauge ? (
          <View style={StyleSheet.absoluteFill} pointerEvents="none" aria-hidden>
            {Array.from({ length: 101 }, (_, index) => {
              const fraction = index / 100;
              const length = (index % 10 === 0 ? 27 : index % 5 === 0 ? 21 : 13) * scale;
              const { x, y } = point(fraction, 163 - length / scale / 2);
              const inBand = fraction >= gauge.expectedBand[0] && fraction <= gauge.expectedBand[1];
              return <View key={index} style={[styles.tick, {
                left: x - 1.5, top: y - length / 2, width: 3 * scale, height: length,
                backgroundColor: inBand ? dial.aqua : gauge.marker === null || fraction <= gauge.marker ? dial.steel : dial.dim,
                transform: [{ rotate: `${index * 1.8 - 90}deg` }],
              }]} />;
            })}
            {Array.from({ length: 6 }, (_, index) => {
              const { x, y } = point(index / 5, 120);
              return <Text key={index} style={[styles.axis, { left: x - 27, top: y - 9 }]} maxFontSizeMultiplier={1}>{gaugeMark(gauge.minimum + (gauge.maximum - gauge.minimum) * index / 5)}</Text>;
            })}
            {marker ? <View style={[styles.marker, { left: marker.x - 7, top: marker.y - 7, backgroundColor: gauge.outside ? dial.orange : dial.aqua }]} /> : null}
          </View>
        ) : null}
        <View style={[styles.amount, { top: (gauge ? 103 : 8) * scale }]}>
          <View style={styles.inline}>
            <Text variant="display2" tone="inverse" testID="instrument-value" numberOfLines={1} adjustsFontSizeToFit
              style={[styles.value, readoutStyle(value, size - 136 - unitSpace, 78 * scale, fontScale), { lineHeight: 84 * scale }]}>{value}</Text>
            {unit ? <Text variant="headline" style={styles.light}>{unitLabel(unit)}</Text> : null}
          </View>
          {gauge?.status ? <Text variant="subhead" tone="inverse" align="center" style={styles.bold}>{gauge.status}</Text> : null}
        </View>
      </View>}
      {gauge ? <View style={[styles.inline, styles.expected]}><View style={styles.dot} /><Text variant="subhead" style={styles.light}>{readingText.expectedValue(rangeText(gauge.expected))}</Text></View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  compact: { gap: 5, paddingHorizontal: 16, paddingBottom: 16 },
  rail: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', height: 36 },
  pointer: { position: 'absolute', bottom: -2, height: 38, width: 5, marginLeft: -2, borderRadius: 3 },
  root: { gap: 12, paddingHorizontal: 24, paddingBottom: 27 },
  meta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 8, rowGap: 4, minHeight: 30 },
  code: { fontFamily: 'GeistMono-500', fontSize: 12, letterSpacing: 0.55, color: dial.ghost },
  status: { fontFamily: 'Geist-600', color: dial.aqua, flexShrink: 1 },
  title: { fontSize: 30, lineHeight: 35, letterSpacing: -1.25 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tick: { position: 'absolute', borderRadius: 2 },
  axis: { position: 'absolute', color: dial.ghost, fontFamily: 'Geist-500', fontSize: 13, lineHeight: 18, textAlign: 'center', width: 54 },
  marker: { position: 'absolute', width: 14, height: 14, borderRadius: 7 },
  amount: { position: 'absolute', left: 40, right: 40, alignItems: 'center', gap: 0 },
  value: { fontFamily: 'Geist-600', flexShrink: 1 },
  light: { color: dial.ghost, fontFamily: 'Geist-600', flexShrink: 1 },
  bold: { fontFamily: 'Geist-600' },
  expected: { justifyContent: 'center', minHeight: 24 },
  dot: { backgroundColor: dial.aqua, width: 8, height: 8, borderRadius: 4 },
});

export function ExpectedReading({ card }: { card: StoredStepCard }) {
  const { tenant } = useSignedIn();
  const expected = card.expected && expectedIn(card.expected, preferredUnit(card.expected.unit, tenant.unit_system));
  return expected ? (
    <View style={expectedStyles.panel}>
      <Text variant="kicker" style={styles.light}>{readingText.expected}</Text>
      <Text variant="display" tone="inverse" align="center">{rangeText(expected)}</Text>
    </View>
  ) : null;
}

const expectedStyles = StyleSheet.create({
  panel: { backgroundColor: color.offline.bg, borderRadius: 22, minHeight: 167, padding: 20, alignItems: 'center', justifyContent: 'center', gap: 8 },
});
