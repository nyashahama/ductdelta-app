import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import type { Quantity, StoredStepCard, Unit } from '@/api/schemas';
import { Button, Chip, color, haptics, Icon, IconButton, PressableScale, radius, Sheet, space, Text, touch } from '@/ui';

import { expectedText } from './StepCardView';
import { allUnits, checkReading, compareToExpected, compatibleUnits, formatNumber, parseReading, pressKey, unitLabel } from './units';

const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'sign', '0', '.'] as const;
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
  const expectedUnit = card.expected?.unit;
  const [text, setText] = useState(initial ? formatNumber(initial.value) : '');
  const [unit, setUnit] = useState<Unit>(initial?.unit ?? expectedUnit ?? 'VAC');
  const [confirmed, setConfirmed] = useState(false);
  const [showAll, setShowAll] = useState(!expectedUnit);

  const check = checkReading(text, unit);
  const value = parseReading(text);
  const comparison = value !== null ? compareToExpected(value, unit, card.expected) : null;
  const units = showAll ? allUnits : compatibleUnits(expectedUnit ?? unit);
  const canSubmit = value !== null && check.kind !== 'impossible' && check.kind !== 'invalid' && (check.kind !== 'unusual' || confirmed);

  function press(key: string) {
    haptics.tap();
    setText((current) => pressKey(current, key));
    setConfirmed(false);
  }

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={title ?? 'Record reading'}
      subtitle={card.expected ? `Expected ${expectedText(card.expected)}` : card.title}
      footer={
        <Button
          label={value !== null ? `Record ${formatNumber(value)} ${unitLabel(unit)}` : 'Record reading'}
          size="large"
          block
          disabled={!canSubmit}
          onPress={() => value !== null && onSubmit({ value, unit }, check.kind === 'unusual' && confirmed)}
          testID="record-reading"
        />
      }
      testID="reading-sheet"
    >
      <View style={styles.display} accessibilityLiveRegion="polite" accessibilityLabel={value !== null ? `${formatNumber(value)} ${unitLabel(unit)}` : 'No reading entered'}>
        <Text variant="display2" tone={text ? 'primary' : 'muted'} style={styles.value} numberOfLines={1} adjustsFontSizeToFit testID="reading-value">
          {text || '0'}
        </Text>
        <Text variant="title2" tone="secondary" style={styles.unit}>
          {unitLabel(unit)}
        </Text>
        <IconButton icon="backspace-outline" label="Delete" onPress={() => press('back')} testID="key-back" />
      </View>

      {comparison ? (
        <View style={styles.compare}>
          <Icon name={comparison === 'within' ? 'check-circle' : comparison === 'below' ? 'arrow-down-circle' : 'arrow-up-circle'} size={20} tint={comparison === 'within' ? color.verified.text : color.unverified.text} />
          <Text variant="callout" tone={comparison === 'within' ? 'verified' : 'unverified'}>
            {comparison === 'within' ? 'Within the expected range' : comparison === 'below' ? 'Below the expected range' : 'Above the expected range'}
          </Text>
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

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.units} keyboardShouldPersistTaps="handled">
        {units.map((u) => (
          <Chip
            key={u}
            label={unitLabel(u)}
            selected={u === unit}
            onPress={() => {
              setUnit(u);
              setConfirmed(false);
            }}
            testID={`unit-${u}`}
          />
        ))}
        {!showAll ? <Chip label="Other unit" icon="dots-horizontal" onPress={() => setShowAll(true)} /> : null}
      </ScrollView>

      <View style={styles.pad}>
        {keys.map((key) => (
          <PressableScale
            key={key}
            depth={0.94}
            onPress={() => press(key)}
            accessibilityRole="button"
            accessibilityLabel={keyNames[key] ?? key}
            style={styles.key}
            testID={`key-${key}`}
          >
            <Text variant="reading" align="center">
              {key === 'sign' ? '±' : key}
            </Text>
          </PressableScale>
        ))}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  display: { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: color.action.secondaryBg, borderRadius: radius.button, padding: space.sm },
  value: { flex: 1, textAlign: 'right' },
  unit: { minWidth: 56 },
  compare: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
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
  units: { gap: space.sm, paddingVertical: space.xs },
  pad: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, justifyContent: 'space-between' },
  key: {
    width: '31.5%',
    height: touch.key,
    borderRadius: radius.button,
    backgroundColor: color.bg.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
