import { useState } from 'react';
import { useIsFocused } from 'expo-router';
import { TouchableRipple } from 'react-native-paper';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import type { Quantity, StoredStepCard, Unit } from '@/api/schemas';
import { Button, Chip, color, haptics, Icon, IconButton, PressableScale, radius, Sheet, space, Text, touch, type as typography } from '@/ui';

import { Citations, expectedText } from './StepCardView';
import { allUnits, checkReading, compareToExpected, compatibleUnits, formatNumber, parseReading, pressKey, unitLabel } from './units';

const keyRows = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['sign', '0', '.']] as const;
const keyNames: Record<string, string> = { sign: 'Plus or minus', '.': 'Decimal point' };

type Props = {
  visible: boolean;
  onClose: () => void;
  card: StoredStepCard;
  /** Prefill when correcting an earlier reading. */
  initial?: Quantity | null;
  title?: string;
  onSubmit: (quantity: Quantity, confirmedOutOfRange: boolean) => void;
};

/**
 * A big-key number pad for meter readings: no system keyboard, works with
 * gloves, and warns before the server would refuse a value.
 */
export function ReadingSheet({ visible, onClose, card, initial, title, onSubmit }: Props) {
  const focused = useIsFocused();
  const expectedUnit = card.expected?.unit;
  const [text, setText] = useState(() => initial ? new Intl.NumberFormat('en-US', { useGrouping: false, maximumSignificantDigits: 21 }).format(initial.value) : '');
  const [unit, setUnit] = useState<Unit>(initial?.unit ?? expectedUnit ?? 'VAC');
  const [confirmed, setConfirmed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [choosingUnit, setChoosingUnit] = useState(false);

  const { fontScale } = useWindowDimensions();
  const [valueWidth, setValueWidth] = useState(0);
  // Reserve two thirds of an em per tabular digit. The web Text implementation
  // ignores adjustsFontSizeToFit, and the unit and delete targets must stay put.
  const fontSize = valueWidth && text
    ? Math.min(typography.display2.fontSize, valueWidth / (text.length * (2 / 3) * fontScale))
    : typography.display2.fontSize;
  const check = checkReading(text, unit);
  const value = parseReading(text);
  const comparison = value !== null ? compareToExpected(value, unit, card.expected) : null;
  const units = showAll || !expectedUnit ? allUnits : compatibleUnits(expectedUnit);
  const canSubmit = value !== null && check.kind !== 'impossible' && check.kind !== 'invalid' && (check.kind !== 'unusual' || confirmed);

  function press(key: string) {
    haptics.tap();
    setText((current) => pressKey(current, key));
    setConfirmed(false);
  }

  return (
    <Sheet
      visible={visible && focused}
      expanded
      onClose={onClose}
      title={card.title}
      subtitle={title}
      footer={
        <Button
          label={value !== null ? `Record ${text} ${unitLabel(unit)}` : 'Record reading'}
          size="large"
          block
          disabled={!canSubmit}
          onPress={() => value !== null && onSubmit({ value, unit }, check.kind === 'unusual' && confirmed)}
          testID="record-reading"
        />
      }
      testID="reading-sheet"
    >
      <View style={styles.instrument}>
        <View style={styles.display}>
          <Text
            variant="display2"
            tone={text ? 'primary' : 'muted'}
            style={[styles.value, { fontSize }]}
            onLayout={({ nativeEvent }) => setValueWidth(nativeEvent.layout.width)}
            numberOfLines={1}
            adjustsFontSizeToFit
            accessibilityLiveRegion="polite"
            accessibilityLabel={text || 'No reading entered'}
            testID="reading-value"
          >
            {text || '—'}
          </Text>
          <PressableScale
            onPress={() => setChoosingUnit(!choosingUnit)}
            accessibilityRole="button"
            accessibilityLabel={`Change unit, currently ${unitLabel(unit)}`}
            accessibilityState={{ expanded: choosingUnit }}
            style={styles.unit}
          >
            <Text variant="headline" tone="action">{unitLabel(unit)}</Text>
            <Icon name={choosingUnit ? 'chevron-up' : 'chevron-down'} size={16} tint={color.action.primary} />
          </PressableScale>
          <IconButton icon="backspace-outline" label="Delete" onPress={() => press('back')} testID="key-back" />
        </View>
        <Text variant="subhead" tone="secondary">
          {card.expected ? `Expected ${expectedText(card.expected)}` : null}
          {comparison ? (
            <Text variant="subhead" tone={comparison === 'within' ? 'verified' : 'unverified'}>
              {` · ${comparison === 'within' ? 'Within range' : comparison === 'below' ? 'Below range' : 'Above range'}`}
            </Text>
          ) : null}
        </Text>
      </View>
      {choosingUnit ? (
        <View style={styles.units}>
          {units.map((u) => (
            <Chip key={u} label={unitLabel(u)} selected={u === unit} onPress={() => {
              setUnit(u);
              setConfirmed(false);
              setChoosingUnit(false);
            }} testID={`unit-${u}`} />
          ))}
          {expectedUnit && !showAll ? <Chip label="Other unit" icon="dots-horizontal" onPress={() => setShowAll(true)} /> : null}
        </View>
      ) : null}

      {check.kind === 'impossible' ? (
        <Text variant="callout" tone="danger" testID="reading-impossible">
          {`That is not a possible ${unitLabel(unit)} reading (${formatNumber(check.range[0])} to ${formatNumber(check.range[1])}).`}
        </Text>
      ) : null}
      {check.kind === 'unusual' ? (
        <PressableScale
          onPress={() => {
            haptics.press();
            setConfirmed((c) => !c);
          }}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: confirmed }}
          style={[styles.confirm, confirmed && styles.confirmOn]}
          testID="confirm-out-of-range"
        >
          <Icon name={confirmed ? 'checkbox-marked' : 'checkbox-blank-outline'} size={26} tint={color.unverified.text} />
          <View style={styles.flex}>
            <Text variant="bodyStrong" tone="unverified">
              Unusual for HVAC work
            </Text>
            <Text variant="footnote" tone="unverified">
              {`Usually ${formatNumber(check.range[0])} to ${formatNumber(check.range[1])} ${unitLabel(unit)}. Check the meter, then tick to record it anyway.`}
            </Text>
          </View>
        </PressableScale>
      ) : null}

      <View style={styles.pad}>
        {keyRows.map((row) => (
          <View style={styles.keyRow} key={row[0]}>
            {row.map((key) => (
              <TouchableRipple
                key={key}
                onPress={() => press(key)}
                accessibilityRole="button"
                accessibilityLabel={keyNames[key] ?? key}
                style={styles.key}
                testID={`key-${key}`}
              >
                <Text variant="reading" align="center">{key === 'sign' ? '±' : key}</Text>
              </TouchableRipple>
            ))}
          </View>
        ))}
      </View>
      <Citations card={card} compact />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  instrument: { gap: space.xs, paddingBottom: space.sm },
  display: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  value: { flex: 1, textAlign: 'left' },
  unit: { minHeight: touch.min, minWidth: touch.min, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs, paddingHorizontal: space.sm, borderRadius: radius.sm, backgroundColor: color.action.secondaryBg },
  confirm: {
    flexDirection: 'row',
    gap: space.md,
    alignItems: 'flex-start',
    padding: space.md,
    borderRadius: radius.button,
    borderWidth: 1.5,
    borderColor: color.unverified.border,
    backgroundColor: color.unverified.bg,
  },
  confirmOn: { borderWidth: 2.5 },
  flex: { flex: 1, gap: 2 },
  units: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  pad: { gap: 1, padding: 1, backgroundColor: color.border.subtle, borderRadius: radius.button, overflow: 'hidden' },
  keyRow: { flexDirection: 'row', gap: 1 },
  key: { flex: 1, minHeight: touch.key, backgroundColor: color.bg.surface, alignItems: 'center', justifyContent: 'center' },
});
