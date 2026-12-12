import { useIsFocused } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { Modal, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Quantity, StoredStepCard, Unit } from '@/api/schemas';
import { Button, Chip, color, haptics, Icon, IconButton, PressableScale, Text } from '@/ui';

import { rangeText } from './ReadingInstrument';
import { Citations, SafetyNote } from './StepCardView';
import { allUnits, checkReading, compatibleUnits, formatNumber, parseReading, pressKey, readingGauge, readingInputText, unitLabel } from './units';

const keyRows = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['sign', '0', '.']] as const;
const keyNames: Record<string, string> = { sign: 'Plus or minus', '.': 'Decimal point' };

type Props = {
  visible: boolean;
  onClose: () => void;
  card: StoredStepCard;
  context?: string;
  initial?: Quantity | null;
  initialText?: string;
  initialUnit?: Unit;
  fixedUnit?: Unit;
  title?: string;
  onChange?: (text: string, unit: Unit) => void;
  onSubmit: (quantity: Quantity, confirmedOutOfRange: boolean) => void;
};

/** The full-screen input keeps large, consistent targets for a gloved hand. */
export function ReadingSheet({ visible, onClose, card, context, initial, initialText, initialUnit, fixedUnit, title, onChange, onSubmit }: Props) {
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const { height, fontScale } = useWindowDimensions();
  const expectedUnit = card.expected?.unit;
  const [text, setText] = useState(() => initialText ?? (initial ? readingInputText(initial.value) : ''));
  const [unit, setUnit] = useState<Unit>(fixedUnit ?? initialUnit ?? initial?.unit ?? expectedUnit ?? 'VAC');
  const [confirmed, setConfirmed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [help, setHelp] = useState(false);
  const [valueWidth, setValueWidth] = useState(0);
  const check = checkReading(text, unit, expectedUnit);
  const value = parseReading(text);
  const gauge = readingGauge(card.expected, value !== null ? { value, unit } : null);
  const units = expectedUnit ? compatibleUnits(expectedUnit) : [unit];
  const incompatible = check.kind === 'incompatible';
  const canSubmit = check.kind === 'ok' || (check.kind === 'unusual' && confirmed);
  const compact = height - insets.top - insets.bottom < 760;
  const maxFont = compact ? 60 : 78;
  const fontSize = valueWidth && text ? Math.max(14, Math.min(maxFont, (valueWidth - 65) / (text.length * (2 / 3) * fontScale))) : maxFont;

  function change(next: string, nextUnit: Unit) {
    setText(next);
    setUnit(nextUnit);
    setConfirmed(false);
    onChange?.(next, nextUnit);
  }

  function press(key: string) {
    haptics.tap();
    change(pressKey(text, key), unit);
  }

  return (
    <Modal visible={visible && focused} animationType="slide" transparent statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <StatusBar style="dark" />
      <View style={[styles.root, { paddingTop: insets.top, paddingBottom: Math.max(16, insets.bottom) }]} accessibilityViewIsModal testID="reading-sheet">
        <View style={styles.screen}>
          <View style={[styles.header, compact && { minHeight: 56 }]}>
            <IconButton icon="arrow-left" label={fixedUnit ? 'Back to repair' : 'Back to diagnosis'} onPress={onClose} />
            <Text variant="headline" align="center" accessibilityRole="header" numberOfLines={2} style={styles.flex}>{title ?? card.title}</Text>
            <IconButton icon="help-circle-outline" label="Reading help" onPress={() => setHelp((open) => !open)} />
          </View>
          <ScrollView contentContainerStyle={[styles.content, compact && styles.compactContent]} keyboardShouldPersistTaps="handled" bounces={false}>
            <View style={[styles.instrument, compact && styles.compactInstrument]}>
              <View style={styles.context}>
                {context ? <Text style={styles.code} numberOfLines={1}>{context}</Text> : <View />}
                {card.expected ? <Text variant="footnote" style={styles.light}>{`${rangeText(card.expected)} expected`}</Text> : null}
              </View>
              <View style={styles.display}>
                <View style={styles.amount} onLayout={({ nativeEvent }) => setValueWidth(nativeEvent.layout.width)}>
                  <Text variant="display2" tone="inverse" style={[styles.value, { fontSize, lineHeight: maxFont + 10 }]}
                    numberOfLines={1} adjustsFontSizeToFit accessibilityLiveRegion="polite" accessibilityLabel={text || 'No reading entered'} testID="reading-value">
                    {text || '—'}
                  </Text>
                  <Text variant="title2" style={styles.light}>{unitLabel(unit)}</Text>
                </View>
                <PressableScale onPress={() => press('back')} accessibilityRole="button" accessibilityLabel="Delete" style={styles.delete} testID="key-back">
                  <Icon name="backspace-outline" size={24} tint={color.text.inverse} />
                </PressableScale>
              </View>
              {gauge?.status ? (
                <View style={styles.status}>
                  <View style={[styles.dot, { backgroundColor: gauge.outside ? '#FF6B29' : '#91F5D0' }]} />
                  <Text variant="subhead" tone="inverse" style={styles.strong}>{gauge.status}</Text>
                </View>
              ) : null}
            </View>
            {!fixedUnit && <View style={styles.segments}>
              {units.map((option) => (
                <PressableScale key={option} onPress={() => { change(text, option); setShowAll(false); }} accessibilityRole="button" accessibilityState={{ selected: option === unit }} style={[styles.unit, option === unit && styles.selected]} testID={`unit-${option}`}>
                  <Text variant="subhead" tone={option === unit ? 'inverse' : 'secondary'} style={styles.strong}>{unitLabel(option)}</Text>
                </PressableScale>
              ))}
              <PressableScale onPress={() => setShowAll((open) => !open)} accessibilityRole="button" accessibilityState={{ expanded: showAll }} style={[styles.unit, incompatible && styles.selected]}>
                <Text variant="subhead" tone={incompatible ? 'inverse' : 'secondary'} style={styles.strong}>{incompatible ? unitLabel(unit) : 'Other unit'}</Text>
              </PressableScale>
            </View>}
            {showAll ? (
              <View style={styles.units}>
                {allUnits.filter((option) => !units.includes(option)).map((option) => (
                  <Chip key={option} label={unitLabel(option)} selected={option === unit} onPress={() => { change(text, option); setShowAll(false); }} testID={`unit-${option}`} />
                ))}
              </View>
            ) : null}
            {incompatible ? <Text variant="callout" tone="danger" accessibilityRole="alert">{`This step needs ${units.map(unitLabel).join(' or ')}. Select the unit shown on your meter or add a note instead.`}</Text> : null}
            {check.kind === 'impossible' ? (
              <Text variant="callout" tone="danger" testID="reading-impossible">
                {`That is not a possible ${unitLabel(unit)} reading (${formatNumber(check.range[0])} to ${formatNumber(check.range[1])}).`}
              </Text>
            ) : null}
            {check.kind === 'unusual' ? (
              <PressableScale onPress={() => setConfirmed((current) => !current)} accessibilityRole="checkbox" accessibilityState={{ checked: confirmed }} style={styles.confirm} testID="confirm-out-of-range">
                <Icon name={confirmed ? 'checkbox-marked' : 'checkbox-blank-outline'} size={24} tint={color.unverified.text} />
                <View style={styles.flex}>
                  <Text variant="bodyStrong" tone="unverified">Unusual for HVAC work</Text>
                  <Text variant="footnote" tone="unverified">{`Usually ${formatNumber(check.range[0])} to ${formatNumber(check.range[1])} ${unitLabel(unit)}. Check the meter, then tick to record it anyway.`}</Text>
                </View>
              </PressableScale>
            ) : null}
            {help ? <><SafetyNote card={card} /><Text variant="callout" tone="secondary">{card.instruction}</Text></> : null}

            <View style={[styles.pad, compact && { paddingTop: 0, gap: 6 }]}>
              {keyRows.map((row) => (
                <View style={styles.keyRow} key={row[0]}>
                  {row.map((key) => (
                    <PressableScale key={key} onPress={() => press(key)} accessibilityRole="button" accessibilityLabel={keyNames[key] ?? key} style={[styles.key, compact && styles.compactKey, keyNames[key] && styles.otherKey]} testID={`key-${key}`}>
                      <Text variant="reading" align="center" style={styles.digit}>{key === 'sign' ? '±' : key}</Text>
                    </PressableScale>
                  ))}
                </View>
              ))}
            </View>
            <Citations card={card} compact testIDPrefix="reading-source" />
          </ScrollView>
          <View style={[styles.footer, compact && { paddingHorizontal: 16, paddingTop: 6 }]}>
            <Button
              label={value !== null ? `${title ? 'Save' : 'Record'} ${text} ${unitLabel(unit)}` : 'Record reading'}
              iconRight={canSubmit ? 'arrow-right' : undefined}
              size="large"
              block
              disabled={!canSubmit}
              onPress={() => canSubmit && value !== null && onSubmit({ value, unit }, check.kind === 'unusual' && confirmed)}
              testID="record-reading"
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F3F4F6' },
  screen: { flex: 1, width: '100%', maxWidth: 560, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 66, paddingHorizontal: 12, gap: 8 },
  content: { paddingHorizontal: 24, paddingTop: 7, paddingBottom: 12, gap: 12 },
  instrument: { gap: 3, minHeight: 198, backgroundColor: color.offline.bg, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 17 },
  compactContent: { paddingHorizontal: 16, paddingTop: 2, gap: 6 },
  compactInstrument: { minHeight: 138, paddingVertical: 8 },
  context: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 18 },
  code: { color: '#C6D0E2', fontFamily: 'GeistMono-500', fontSize: 12, letterSpacing: 0.55, textTransform: 'uppercase', flexShrink: 1 },
  light: { color: '#C6D0E2', flexShrink: 1 },
  display: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  amount: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  value: { flexShrink: 1, fontFamily: 'Geist-600', letterSpacing: -4 },
  delete: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#343E50', alignItems: 'center', justifyContent: 'center' },
  status: { flexDirection: 'row', alignItems: 'center', minHeight: 24, gap: 8 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  strong: { fontFamily: 'Geist-600' },
  confirm: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', padding: 12, borderRadius: 16, backgroundColor: color.unverified.bg },
  flex: { flex: 1 },
  units: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  segments: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  unit: { minHeight: 50, flex: 1, alignItems: 'center', justifyContent: 'center', padding: 8, borderRadius: 14 },
  selected: { backgroundColor: color.offline.bg },
  pad: { gap: 10, paddingTop: 8 },
  keyRow: { flexDirection: 'row', gap: 9 },
  key: { flex: 1, minHeight: 72, backgroundColor: color.bg.canvas, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  compactKey: { minHeight: 64 },
  otherKey: { backgroundColor: '#E9ECF0' },
  digit: { fontFamily: 'Geist-500', fontSize: 30, lineHeight: 35 },
  footer: { paddingHorizontal: 24, paddingTop: 12 },
});
