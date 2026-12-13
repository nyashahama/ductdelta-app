import { useEffect, useState } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition, ReduceMotion } from 'react-native-reanimated';

import { Button, color, Icon, IconButton, PressableScale, radius, SectionHeader, space, Text, TextField, touch, type } from '@/ui';

import { RepairSection, useNewEntry, type useRepairScroll } from './RepairSection';
import { enteredCodes, faultCodeError, fixLimits, remainingFixErrors, rowKey, type FixErrors, type FixForm } from './fixForm';

type Props = {
  form: FixForm;
  busy?: boolean;
  scroll: ReturnType<typeof useRepairScroll>;
  onChange: (form: FixForm) => void;
  errors: FixErrors;
  /** Show the symptom field: required when the job has none. */
  symptom: 'required' | 'optional' | 'hidden';
  symptomHint?: string;
  mode?: 'repair' | 'review' | 'edit';
};

const layout = LinearTransition.duration(200).reduceMotion(ReduceMotion.System);

// A new Save attempt can open a closed section. Keep it open as the error
// clears and let the technician close it again, even with an invalid entry.
function useSection(attempt: FixErrors, field: 'parts' | 'refrigerant' | 'fault_codes', initiallyOpen = false) {
  const [choice, choose] = useState({ expanded: initiallyOpen || !!attempt[field], attempt });
  const expanded = choice.expanded || (choice.attempt !== attempt && !!attempt[field]);
  return { expanded, toggle: () => choose({ expanded: !expanded, attempt }) };
}

export function FixRecordForm({ form, busy = false, onChange, scroll, errors: submitted, symptom, symptomHint, mode = 'repair' }: Props) {
  const { fontScale } = useWindowDimensions();
  const { reveal, invalid } = scroll;
  // Leave room for 99999999.99, both input borders and the text padding.
  const column = { flexBasis: 112 * fontScale + 2 * space.lg + 4, flexGrow: 1, flexShrink: 1 };
  const code = form.pendingCode ?? '';
  const { ref: first, fieldRef: firstField } = invalid;
  const lastPart = useNewEntry(form.parts.length, reveal);
  const lastGas = useNewEntry(form.refrigerant.length, reveal);
  const errors = remainingFixErrors(form, submitted);
  const firstKey = Object.keys(errors)[0];
  useEffect(() => {
    // Focus only on a save attempt. Typing must not jump to the next field.
    if (!Object.keys(submitted).length) return;
    // A collapsed section must finish mounting before requesting focus.
    const frame = requestAnimationFrame(() => {
      first.current?.focus();
      reveal(firstField.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [submitted, reveal, first, firstField]);

  function rowError(section: 'parts' | 'refrigerant', key: string, field: string) {
    const error = errors[section];
    if (error?.key !== key || error.field !== field) return {};
    return {
      ...(firstKey === section ? invalid : {}),
      error: error.message,
    };
  }
  const gas = useSection(submitted, 'refrigerant');
  const materials = useSection(submitted, 'parts');
  const codes = useSection(submitted, 'fault_codes', !!code);
  const [part] = form.parts;
  const materialsText = form.parts.length > 1 ? `${form.parts.length} part entries`
    : !part ? 'None used' : !part.part_number.trim() ? 'Part number needed'
      : [part.quantity.trim(), part.part_number.trim()].filter(Boolean).join(' × ');
  const gasText = form.refrigerant.length > 1 ? `${form.refrigerant.length} refrigerant entries`
    : form.refrigerant[0]?.refrigerant.trim() || (form.refrigerant.length ? 'Type needed' : 'None used');
  const faultCodes = enteredCodes(form);
  const codeError = faultCodeError(faultCodes);
  const details = [
    faultCodes.length > 1 ? `${faultCodes.length} fault codes` : faultCodes[0],
    mode !== 'repair' && form.notes.trim() ? 'Notes added' : null,
  ].filter(Boolean).join(' · ');
  const set = (patch: Partial<FixForm>) => onChange({ ...form, ...patch });

  function addCode() {
    if (code.trim() && !codeError && !busy) set({ fault_codes: faultCodes, pendingCode: '' });
  }

  return (
    <View style={styles.root}>
      {symptom !== 'hidden' ? (
        <TextField
          editable={!busy}
          label="Symptom"
          value={form.symptom}
          onChangeText={(text) => set({ symptom: text })}
          multiline
          maxLength={fixLimits.symptom}
          hint={symptom === 'optional' ? (symptomHint ?? 'Optional') : undefined}
          {...(firstKey === 'symptom' ? invalid : {})}
          error={errors.symptom}
          testID="fix-symptom"
        />
      ) : null}
      <TextField
        editable={!busy}
        label="Confirmed cause"
        numberOfLines={previewLines}
        value={form.root_cause}
        onChangeText={(text) => set({ root_cause: text })}
        multiline
        maxLength={fixLimits.root_cause}
        placeholder={errors.root_cause ? undefined : 'e.g. Run capacitor failed open'}
        {...(firstKey === 'root_cause' ? invalid : {})}
        error={errors.root_cause}
        style={styles.causeInput}
        testID="fix-root-cause"
      />
      <TextField
        editable={!busy}
        label="Work completed"
        numberOfLines={previewLines}
        value={form.action}
        onChangeText={(text) => set({ action: text })}
        multiline
        maxLength={fixLimits.action}
        placeholder={errors.action ? undefined : 'e.g. Replaced the capacitor and confirmed amp draw'}
        {...(firstKey === 'action' ? invalid : {})}
        error={errors.action}
        style={errors.action ? styles.causeInput : styles.actionInput}
        testID="fix-action"
      />

      <RepairSection
        icon="layers-outline"
        title="Parts"
        subtitle={materialsText}
        {...materials}
        reveal={reveal}
      >
        <View style={styles.root}>
          <SectionHeader title="Parts used" />
          {form.parts.map((part, index) => (
            <View key={part.key} ref={index === form.parts.length - 1 ? lastPart : undefined} style={styles.rowCard}>
              <View style={styles.rowHead}>
                <Text variant="subhead" tone="secondary" style={styles.bold}>
                  {`Part ${index + 1}`}
                </Text>
                <IconButton disabled={busy} icon="trash-can-outline" label={`Remove part ${index + 1}`} onPress={() => set({ parts: form.parts.filter((p) => p.key !== part.key) })} />
              </View>
              <View style={styles.pair}>
                <View style={column}>
                  <TextField
                    editable={!busy}
                    label="Part number"
                    {...rowError('parts', part.key, 'part_number')}
                    value={part.part_number}
                    onChangeText={(text) => set({ parts: form.parts.map((p) => (p.key === part.key ? { ...p, part_number: text } : p)) })}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    maxLength={fixLimits.partNumber}
                  />
                </View>
                <View style={column}>
                  <TextField
                    editable={!busy}
                    label="Qty"
                    {...rowError('parts', part.key, 'quantity')}
                    value={part.quantity}
                    onChangeText={(text) => set({ parts: form.parts.map((p) => (p.key === part.key ? { ...p, quantity: text } : p)) })}
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </View>
              </View>
              <TextField
                editable={!busy}
                label="Description"
                value={part.description}
                onChangeText={(text) => set({ parts: form.parts.map((p) => (p.key === part.key ? { ...p, description: text } : p)) })}
                maxLength={fixLimits.partDescription}
                hint="Optional"
              />
            </View>
          ))}
          {form.parts.length < fixLimits.parts ? (
            <Button
              disabled={busy}
              label="Add part"
              variant="ghost"
              icon="plus"
              onPress={() => set({ parts: [...form.parts, { key: rowKey(), part_number: '', description: '', quantity: '1' }] })}
              testID="add-part"
            />
          ) : null}
        </View>
      </RepairSection>

      <RepairSection
        icon="snowflake"
        title="Refrigerant"
        subtitle={gasText}
        {...gas}
        reveal={reveal}
      >
        <View style={styles.root}>
          {form.refrigerant.map((entry, index) => (
            <View key={entry.key} ref={index === form.refrigerant.length - 1 ? lastGas : undefined} style={styles.rowCard}>
              <View style={styles.rowHead}>
                <Text variant="subhead" tone="secondary" style={styles.bold}>
                  {`Refrigerant ${index + 1}`}
                </Text>
                <IconButton disabled={busy} icon="trash-can-outline" label={`Remove refrigerant ${index + 1}`} onPress={() => set({ refrigerant: form.refrigerant.filter((r) => r.key !== entry.key) })} />
              </View>
              <TextField
                editable={!busy}
                label="Type"
                maxLength={20}
                {...rowError('refrigerant', entry.key, 'refrigerant')}
                value={entry.refrigerant}
                onChangeText={(text) => set({ refrigerant: form.refrigerant.map((r) => (r.key === entry.key ? { ...r, refrigerant: text } : r)) })}
                autoCapitalize="characters"
                autoCorrect={false}
                placeholder="R-410A"
              />
              <View style={styles.pair}>
                <View style={column}>
                  <TextField
                    editable={!busy}
                    label="Recovered (lb)"
                    {...rowError('refrigerant', entry.key, 'recovered')}
                    value={entry.recovered}
                    onChangeText={(text) => set({ refrigerant: form.refrigerant.map((r) => (r.key === entry.key ? { ...r, recovered: text } : r)) })}
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </View>
                <View style={column}>
                  <TextField
                    editable={!busy}
                    label="Charged (lb)"
                    {...rowError('refrigerant', entry.key, 'charged')}
                    value={entry.charged}
                    onChangeText={(text) => set({ refrigerant: form.refrigerant.map((r) => (r.key === entry.key ? { ...r, charged: text } : r)) })}
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </View>
              </View>
            </View>
          ))}
          {form.refrigerant.length < fixLimits.refrigerant ? (
            <Button
              disabled={busy}
              label="Add refrigerant"
              variant="ghost"
              icon="plus"
              onPress={() => set({ refrigerant: [...form.refrigerant, { key: rowKey(), refrigerant: form.unitRefrigerant ?? '', recovered: '0', charged: '0' }] })}
            />
          ) : null}
        </View>
      </RepairSection>

      {mode === 'repair' ? <TextField editable={!busy} label="Service notes" value={form.notes} onChangeText={(text) => set({ notes: text })} multiline maxLength={fixLimits.notes} style={styles.actionInput} /> : null}
      <RepairSection
        icon="notebook-outline"
        title={mode === 'repair' ? 'Fault codes' : 'Codes & notes'}
        subtitle={details}
        {...codes}
        reveal={reveal}
      >
        <View style={styles.root}>
          {mode !== 'repair' ? <SectionHeader title="Fault codes" /> : null}
          {form.fault_codes.length > 0 ? (
            <View style={styles.codes}>
              {form.fault_codes.map((c, index) => (
                <Animated.View key={`${index}-${c}`} style={styles.codeWrap} entering={FadeIn.duration(150)} exiting={FadeOut.duration(120)} layout={layout}>
                  <PressableScale
                    disabled={busy}
                    onPress={() => set({ fault_codes: form.fault_codes.filter((_, i) => i !== index) })}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove fault code ${c}`}
                    style={styles.code}
                  >
                    <Text variant="bodyStrong" style={styles.tabular}>
                      {c}
                    </Text>
                    <Icon name="close" size={16} tint={color.text.secondary} />
                  </PressableScale>
                </Animated.View>
              ))}
            </View>
          ) : null}
          <View style={styles.addRow}>
            <View style={styles.flex}>
              <TextField
                editable={!busy}
                label="Add a fault code"
                value={code}
                {...(firstKey === 'fault_codes' ? invalid : {})}
                error={codeError}
                onChangeText={pendingCode => set({ pendingCode })}
                onSubmitEditing={addCode}
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="done"
                placeholder="e.g. E4"
              />
            </View>
            <Button label="Add" variant="secondary" onPress={addCode} disabled={busy || !code.trim() || !!codeError} style={styles.addButton} />
          </View>
          {mode !== 'repair' ? <TextField editable={!busy} label="Service notes" value={form.notes} onChangeText={(text) => set({ notes: text })} multiline maxLength={fixLimits.notes} style={styles.actionInput} /> : null}
        </View>
      </RepairSection>
    </View>
  );
}

// Web text areas otherwise hide the third line of a suggested repair.
// Older browsers use the row count. Native inputs already size to their text.
const previewLines = Platform.OS === 'web' ? 3 : undefined;
const reportInput = {
  backgroundColor: color.bg.surface,
  borderColor: color.border.subtle,
  ...(Platform.OS === 'web' && { fieldSizing: 'content', maxHeight: 6 * type.body.lineHeight + 2 * space.md + 4 }),
};

const styles = StyleSheet.create({
  root: { gap: space.lg },
  causeInput: { ...reportInput, minHeight: 56 },
  actionInput: { ...reportInput, minHeight: 86 },
  codes: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  codeWrap: { maxWidth: '100%' },
  code: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    minHeight: touch.min,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.card,
    backgroundColor: color.bg.sunken,
  },
  tabular: { minWidth: 0, flexShrink: 1, fontVariant: ['tabular-nums'] },
  addRow: { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm },
  addButton: { minHeight: 56 },
  flex: { flex: 1 },
  rowCard: { gap: space.md, padding: space.lg, borderRadius: radius.card, backgroundColor: color.bg.surface },
  rowHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginVertical: -space.sm },
  bold: { fontWeight: '700' },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
});
