import { useIsFocused } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useRef, useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Quantity, StoredStepCard, Unit } from '@/api/schemas';
import { useSignedIn } from '@/auth/session';
import { commonText, draftText, readingText } from '@/messages';
import { Banner, Button, Chip, color, haptics, Icon, IconButton, PressableScale, Text } from '@/ui';
import { AppModal } from '@/ui/AppModal';

import { rangeText } from './ReadingInstrument';
import { CardNotices, Citations } from './StepCardView';
import { allUnits, checkReading, compatibleUnits, formatNumber, maxReadingDigits, parseReading, preferredUnit, pressKey, readingGauge, readingInputText, unitLabel } from './units';

const keyRows = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['sign', '0', '.']] as const;
const keyNames: Record<string, string> = { sign: readingText.plusMinus, '.': readingText.decimalPoint };

// The keypad captures its initial digits once. A busy store does not mean
// there is no draft, even after the rest of the visit has opened.
export function EnterReading({ status, open, retry }: {
  status: 'pending' | 'error' | 'success';
  open: () => void;
  retry: () => void;
}) {
  if (status === 'error') return <>
    <Banner tone="danger" title={draftText.cannotCheck}>{readingText.checkDraftFirst}</Banner>
    <Button label={commonText.checkAgain} icon="refresh" size="large" block onPress={retry} />
  </>;
  const checking = status === 'pending';
  return <Button label={checking ? draftText.checkingReading : readingText.enterReading} disabled={checking}
    iconRight={checking ? undefined : 'arrow-right'} size="large" block onPress={open} testID="enter-reading" />;
}

type Props = {
  visible: boolean;
  onClose: () => void;
  card: StoredStepCard;
  context?: string;
  initial?: Quantity | null;
  /** The saved answer for a correction. The starting value may already be adjusted. */
  previous?: Quantity;
  initialText?: string;
  initialUnit?: Unit;
  fixedUnit?: Unit;
  title?: string;
  retrySave?: () => void;
  onChange?: (text: string, unit: Unit) => void;
  onSubmit: (quantity: Quantity, confirmedOutOfRange: boolean) => void;
};

/** The full-screen input keeps large, consistent targets for a gloved hand. */
export function ReadingSheet({ visible, onClose, card, context, initial, previous, initialText, initialUnit, fixedUnit, title, retrySave, onChange, onSubmit }: Props) {
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const { height, width, fontScale } = useWindowDimensions();
  const { tenant } = useSignedIn();
  const expectedUnit = card.expected?.unit;
  const suggestedUnit = expectedUnit ? preferredUnit(expectedUnit, tenant.unit_system) : 'VAC';
  const [entry, setEntry] = useState(() => ({
    text: initialText ?? (initial ? readingInputText(initial.value) : ''),
    unit: fixedUnit ?? initialUnit ?? initial?.unit ?? suggestedUnit,
    confirmed: false,
  }));
  const { text, unit, confirmed } = entry;
  // Several native key events can arrive before a render. Append to the
  // latest input, but only allow submission of the value already on screen.
  const latest = useRef(entry);
  const [showAll, setShowAll] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [help, setHelp] = useState(false);
  const [valueWidth, setValueWidth] = useState(0);
  const check = checkReading(text, unit, expectedUnit);
  const value = parseReading(text);
  const gauge = readingGauge(card.expected, value !== null ? { value, unit } : null, unit);
  const units = expectedUnit ? compatibleUnits(expectedUnit) : [unit];
  const incompatible = check.kind === 'incompatible';
  const unchanged = previous?.value === value && previous.unit === unit;
  const canSubmit = !unchanged && (check.kind === 'ok' || (check.kind === 'unusual' && confirmed));
  const scroller = useRef<ScrollViewInstance>(null);
  const warningTop = useRef(0);
  const available = height - insets.top - Math.max(16, insets.bottom);
  const compact = available < 760;
  const short = available < 610;
  // A 568 dp Android phone with three-button navigation can leave only
  // 496 dp for the entire editor. Keep all 64 dp keys and 48 dp controls.
  const tight = available < 540;
  const stacked = short && width < 304 * fontScale;
  // At large text the separate row can put the decimal key behind Record.
  const largeText = short && fontScale > 1.15;
  const inlineUnit = largeText && !fixedUnit;
  const backLabel = help ? readingText.closeHelp : inlineUnit && choosing ? readingText.closeUnits
    : fixedUnit ? commonText.backToRepair : commonText.backToDiagnosis;
  // At large text sizes or in a shallow window the display must also scroll.
  const pinned = available >= 470 && fontScale <= 1.35;
  const maxFont = largeText ? 26 : tight ? 38 : short ? 42 : compact ? 60 : 78;
  const fontSize = valueWidth && text ? Math.max(14, Math.min(maxFont, (valueWidth - 65) / (text.length * (2 / 3) * fontScale))) : maxFont;

  const measurement = `${text} ${unitLabel(unit)}`;
  const shortAction = (largeText && (measurement.length > 6 || width / fontScale < 205))
    || (measurement.length > 14 && width / fontScale < 370);
  const verb = check.kind === 'impossible' ? readingText.invalid : title ? commonText.save : readingText.recordVerb;
  const action = value === null || shortAction ? readingText.action(verb) : readingText.actionValue(verb, measurement, check.kind === 'impossible');

  function change(next: string, nextUnit: Unit) {
    latest.current = { text: next, unit: nextUnit, confirmed: false };
    setEntry(latest.current);
    onChange?.(next, nextUnit);
  }

  function press(key: string) {
    haptics.tap();
    change(pressKey(latest.current.text, key), latest.current.unit);
  }

  function chooseUnit(option: Unit) {
    change(latest.current.text, option);
    setShowAll(false);
    setChoosing(false);
  }

  function toggleConfirmation() {
    if (latest.current !== entry) return;
    latest.current = { ...entry, confirmed: !confirmed };
    setEntry(latest.current);
  }

  function back() {
    if (help) setHelp(false);
    else if (choosing && inlineUnit) {
      setChoosing(false);
      setShowAll(false);
    } else onClose();
  }

  // Reserve the comparison row before the first digit. Moving the decimal
  // point under a gloved finger can change the order of magnitude.
  const statusWidth = short && !stacked ? Math.floor((width - 64) * 0.42) : undefined;
  // Allow for the dot and gap. A wrapped comparison would shift the keys.
  const space = (statusWidth ?? Math.min(width, 560) - (compact ? 64 : 80)) - 17;
  const characters = Math.floor(space / ((short ? 7.5 : 9) * fontScale));
  let comparison = gauge?.status;
  if (comparison && comparison.length > characters) {
    if (gauge?.result === 'below') comparison = readingText.below.length <= characters ? readingText.below : readingText.low;
    else if (gauge?.result === 'above') comparison = readingText.above.length <= characters ? readingText.above : readingText.high;
    else comparison = readingText.inRange;
  }
  const status = gauge ? (
    <View style={[styles.status, statusWidth ? { width: statusWidth, justifyContent: 'flex-end' } : null, { minHeight: Math.max(tight ? 20 : 24, Math.ceil((short ? 17 : 20) * fontScale) + 1) }]}>
      {gauge.status && <>
        <View style={[styles.dot, { backgroundColor: gauge.outside ? '#FF6B29' : '#91F5D0' }]} />
        <Text variant={short ? 'footnote' : 'subhead'} tone="inverse" accessibilityLabel={gauge.detail ?? undefined}
          style={[styles.strong, styles.difference]}>{comparison}</Text>
      </>}
    </View>
  ) : null;
  const instrument = (
    <View style={[styles.instrument, compact && styles.compactInstrument, short && styles.shortInstrument, tight && styles.tightInstrument]}>
      <View style={[styles.context, stacked && styles.stacked]}>
        {!short && context ? <Text style={styles.code} numberOfLines={1}>{context}</Text> : null}
        {gauge ? <Text variant="footnote" style={styles.light}>{readingText.rangeExpected(rangeText(gauge.expected))}</Text> : null}
        {short && status}
      </View>
      <View style={styles.display}>
        <View style={styles.amount} onLayout={({ nativeEvent }) => setValueWidth(nativeEvent.layout.width)}>
          <Text variant="display2" tone="inverse" style={[styles.value, { fontSize, lineHeight: largeText ? 32 : maxFont + 10, letterSpacing: -fontSize * 0.05 }]}
            numberOfLines={1} adjustsFontSizeToFit accessibilityLiveRegion="polite" accessibilityLabel={text || readingText.empty} testID="reading-value">
            {text || '—'}
          </Text>
          {inlineUnit && !help ? (
            <PressableScale style={styles.unitPicker} accessibilityRole="button"
              accessibilityLabel={readingText.changeUnit(unitLabel(unit))} accessibilityState={{ expanded: choosing }}
              onPress={() => { setChoosing(!choosing); setShowAll(false); }}>
              <Text variant="headline" tone="inverse">{unitLabel(unit)}</Text>
              <Icon name={choosing ? 'chevron-up' : 'chevron-down'} size={18} tint={color.text.inverse} />
            </PressableScale>
          ) : <Text variant="title2" style={styles.light}>{unitLabel(unit)}</Text>}
        </View>
        {!help && <PressableScale onPress={() => press('back')} accessibilityRole="button" accessibilityLabel={commonText.delete} style={[styles.delete, tight && styles.tightDelete]} testID="key-back">
          <Icon name="backspace-outline" size={24} tint={color.text.inverse} />
        </PressableScale>}
      </View>
      {!short && status}
    </View>
  );

  return (
    <AppModal visible={visible && focused} animationType="slide" transparent statusBarTranslucent navigationBarTranslucent onRequestClose={back}
      onShow={() => scroller.current?.scrollTo({ y: 0, animated: false })}>
      <StatusBar style="dark" />
      <View style={[styles.root, { paddingTop: insets.top, paddingBottom: Math.max(16, insets.bottom) }]} accessibilityViewIsModal testID="reading-sheet">
        <View style={styles.screen}>
          <View style={[styles.header, compact && { minHeight: tight ? 48 : 56 }]}>
            <IconButton icon="arrow-left" label={backLabel} onPress={back} />
            <View style={styles.heading}>
              <Text variant={largeText ? 'smallStrong' : 'headline'} align="center" accessibilityRole="header" numberOfLines={largeText && available >= 525 ? 3 : 2}
                aria-hidden={!!retrySave && !help} style={retrySave && !help ? { opacity: 0 } : undefined}
                accessibilityLabel={help ? readingText.help : title ?? card.title}>
                {help ? readingText.help : title ?? (largeText && available < 510 ? commonText.step(card.step_number) : card.title)}
              </Text>
              {retrySave && !help && <PressableScale accessibilityRole="button" accessibilityLabel={draftText.retrySaving}
                accessibilityLiveRegion="assertive" accessibilityHint={readingText.latestUnsaved}
                onPress={() => { if (latest.current === entry) retrySave(); }} style={[StyleSheet.absoluteFill, styles.retry]}>
                <Text variant="smallStrong" tone="danger" chrome align="center">{readingText.retryUnsaved}</Text>
              </PressableScale>}
            </View>
            {help ? <View style={styles.spacer} /> :
              <IconButton icon="help-circle-outline" label={readingText.help} onPress={() => setHelp(true)} />}
          </View>
          {pinned && <View style={[styles.pinned, compact && styles.compactPinned]}>{instrument}</View>}
          <ScrollView key={help ? 'help' : 'input'} ref={scroller} contentContainerStyle={[styles.content, compact && styles.compactContent, short && styles.shortContent, tight && styles.tightContent]} keyboardShouldPersistTaps="handled" bounces={false}>
            {!pinned && instrument}
            {help ? (
              <View style={styles.guidance}>
                <CardNotices card={card} />
                <Text variant="headline">{card.title}</Text>
                <Text>{card.instruction}</Text>
              </View>
            ) : <>
              {!fixedUnit && (!inlineUnit || choosing) && <View style={styles.segments}>
                {units.map((option) => (
                  <PressableScale key={option} onPress={() => chooseUnit(option)} accessibilityRole="button" accessibilityState={{ selected: option === unit }} style={[styles.unit, tight && styles.tightControl, option === unit && styles.selected]} testID={`unit-${option}`}>
                    <Text variant="subhead" tone={option === unit ? 'inverse' : 'secondary'} style={styles.strong}>{unitLabel(option)}</Text>
                  </PressableScale>
                ))}
                <PressableScale onPress={() => setShowAll((open) => !open)} accessibilityRole="button" accessibilityState={{ expanded: showAll }} style={[styles.unit, tight && styles.tightControl, incompatible && styles.selected]}>
                  <Text variant="subhead" tone={incompatible ? 'inverse' : 'secondary'} style={styles.strong}>{incompatible ? unitLabel(unit) : readingText.otherUnit}</Text>
                </PressableScale>
              </View>}
              {showAll && (!inlineUnit || choosing) ? (
                <View style={styles.units}>
                  {allUnits.filter((option) => !units.includes(option)).map((option) => (
                    <Chip key={option} label={unitLabel(option)} selected={option === unit} onPress={() => chooseUnit(option)} testID={`unit-${option}`} />
                  ))}
                </View>
              ) : null}
              {incompatible ? <Text variant="callout" tone="danger" accessibilityRole="alert">{readingText.needsUnit(units.map(unitLabel))}</Text> : null}
              <View style={[styles.pad, compact && { paddingTop: 0, gap: tight ? 3 : short ? 4 : 6 }]}>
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
              {check.kind === 'impossible' ? (
                <Text variant="callout" tone="danger" testID="reading-impossible">
                  {readingText.impossible(unitLabel(unit), formatNumber(check.range[0]), formatNumber(check.range[1]))}
                </Text>
              ) : null}
              {check.kind === 'unusual' && !unchanged ? (
                <PressableScale onPress={toggleConfirmation} accessibilityRole="checkbox" aria-checked={confirmed} style={styles.confirm}
                  onLayout={({ nativeEvent }) => { warningTop.current = nativeEvent.layout.y; }} testID="confirm-out-of-range">
                  <Icon name={confirmed ? 'checkbox-marked' : 'checkbox-blank-outline'} size={24} tint={color.unverified.text} />
                  <View style={styles.flex}>
                    <Text variant="bodyStrong" tone="unverified">{readingText.unusual}</Text>
                    <Text variant="footnote" tone="unverified">{readingText.usual(unitLabel(unit), formatNumber(check.range[0]), formatNumber(check.range[1]), text)}</Text>
                  </View>
                </PressableScale>
              ) : null}
            </>}
            <Citations card={card} compact={!help} testIDPrefix="reading-source" />
          </ScrollView>
          <View style={[styles.footer, compact && { paddingHorizontal: 16, paddingTop: tight ? 3 : 6 }]}>
            {help ?
              <Button label={readingText.backToKeypad} icon="keyboard-outline" size="large" style={tight && styles.tightControl} block onPress={back} /> :
              check.kind === 'unusual' && !confirmed && !unchanged ?
                <Button label={largeText ? readingText.checkValue : readingText.checkUnusual} iconRight="arrow-down" variant="secondary" size="large" style={tight && styles.tightControl} block
                  onPress={() => scroller.current?.scrollTo({ y: warningTop.current, animated: false })} /> :
              <Button
                style={tight && styles.tightControl}
                label={check.kind === 'invalid' ? readingText.digitLimit(maxReadingDigits) : action}
                accessibilityHint={shortAction && value !== null ? measurement : undefined}
                iconRight={canSubmit ? 'arrow-right' : undefined}
                size="large"
                block
                disabled={!canSubmit}
                onPress={() => latest.current === entry && canSubmit && value !== null && onSubmit({ value, unit }, check.kind === 'unusual' && confirmed)}
                testID="record-reading"
              />}
          </View>
        </View>
      </View>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F3F4F6' },
  screen: { flex: 1, width: '100%', maxWidth: 560, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 66, paddingHorizontal: 12, gap: 8 },
  heading: { flex: 1, minHeight: 48, justifyContent: 'center' },
  retry: { justifyContent: 'center', paddingHorizontal: 4, backgroundColor: color.danger.bg, borderRadius: 12 },
  spacer: { width: 48 },
  guidance: { gap: 12, paddingVertical: 8 },
  pinned: { paddingHorizontal: 24, paddingTop: 7 },
  compactPinned: { paddingHorizontal: 16, paddingTop: 2 },
  content: { paddingHorizontal: 24, paddingTop: 12, paddingBottom: 12, gap: 12 },
  instrument: { gap: 3, minHeight: 198, backgroundColor: color.offline.bg, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 17 },
  compactContent: { paddingHorizontal: 16, paddingTop: 6, gap: 6 },
  compactInstrument: { minHeight: 138, paddingVertical: 8 },
  shortContent: { paddingTop: 4, gap: 4 },
  tightContent: { paddingTop: 2, gap: 3 },
  tightInstrument: { minHeight: 74, paddingVertical: 3 },
  tightDelete: { width: 48, height: 48 },
  tightControl: { minHeight: 48, paddingVertical: 6 },
  shortInstrument: { minHeight: 84, gap: 0, paddingVertical: 5 },
  stacked: { flexDirection: 'column', alignItems: 'flex-start', gap: 0 },
  context: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 18 },
  code: { color: '#C6D0E2', fontFamily: 'GeistMono-500', fontSize: 12, letterSpacing: 0.55, textTransform: 'uppercase', flexShrink: 1 },
  light: { color: '#C6D0E2', flexShrink: 1 },
  display: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  amount: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  value: { flexShrink: 1, fontFamily: 'Geist-600' },
  unitPicker: { minWidth: 52, minHeight: 48, paddingHorizontal: 8, borderRadius: 14, flexDirection: 'row', alignItems: 'center',
    justifyContent: 'center', backgroundColor: '#343E50', gap: 3 },
  delete: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#343E50', alignItems: 'center', justifyContent: 'center' },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  difference: { flexShrink: 1 },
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
