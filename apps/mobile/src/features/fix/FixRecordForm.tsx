import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View, type TextInputInstance } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition, ReduceMotion } from 'react-native-reanimated';

import { Button, color, Icon, IconButton, ListRow, PressableScale, radius, SectionHeader, space, Text, TextField, touch } from '@/ui';

import { refForParts } from './fixRecord';
import { enteredCodes, fixLimits, rowKey, validateFix, type FixErrors, type FixForm } from './fixForm';

type Props = {
  form: FixForm;
  onChange: (form: FixForm) => void;
  errors: FixErrors;
  /** Show the symptom field: required when the job has none. */
  symptom: 'required' | 'optional' | 'hidden';
  symptomHint?: string;
  mode?: 'repair' | 'review' | 'edit';
};

const layout = LinearTransition.duration(200).reduceMotion(ReduceMotion.System);

export function FixRecordForm({ form, onChange, errors: submitted, symptom, symptomHint, mode = 'repair' }: Props) {
  const code = form.pendingCode ?? '';
  const first = useRef<TextInputInstance>(null);
  const errors = Object.keys(submitted).length ? validateFix(form, { symptomRequired: symptom === 'required' }) : {};
  const firstKey = Object.keys(errors)[0];
  useEffect(() => {
    // Focus only on a save attempt. Typing must not jump to the next field.
    if (Object.keys(submitted).length) first.current?.focus();
  }, [submitted]);

  function rowError(section: 'parts' | 'refrigerant', key: string, field: string) {
    const error = errors[section];
    if (error?.key !== key || error.field !== field) return {};
    return { ref: firstKey === section ? first : undefined, error: error.message };
  }
  const [gas, setGas] = useState(false);
  const [materials, setMaterials] = useState(false);
  const [codes, setCodes] = useState(!!code);
  const showCodes = codes || !!errors.fault_codes;
  const materialsText = refForParts(form.parts.filter((part) => part.part_number.trim()).map((part) => ({ ...part, quantity: Number(part.quantity.replace(',', '.')) })));
  const showMaterials = materials || !!errors.parts;
  const showGas = gas || !!errors.refrigerant;
  const set = (patch: Partial<FixForm>) => onChange({ ...form, ...patch });

  function addCode() {
    const values = enteredCodes(form);
    if (values.length <= fixLimits.faultCodes) set({ fault_codes: values, pendingCode: '' });
  }

  return (
    <View style={styles.root}>
      {symptom !== 'hidden' ? (
        <TextField
          label="Symptom"
          value={form.symptom}
          onChangeText={(text) => set({ symptom: text })}
          multiline
          maxLength={fixLimits.symptom}
          hint={symptom === 'optional' ? (symptomHint ?? 'Optional') : undefined}
          ref={firstKey === 'symptom' ? first : undefined}
          error={errors.symptom}
          testID="fix-symptom"
        />
      ) : null}
      <TextField
        label="Confirmed cause"
        value={form.root_cause}
        onChangeText={(text) => set({ root_cause: text })}
        multiline
        maxLength={fixLimits.root_cause}
        placeholder="e.g. Run capacitor failed open"
        ref={firstKey === 'root_cause' ? first : undefined}
        error={errors.root_cause}
        style={styles.causeInput}
        testID="fix-root-cause"
      />
      <TextField
        label="Work completed"
        value={form.action}
        onChangeText={(text) => set({ action: text })}
        multiline
        maxLength={fixLimits.action}
        placeholder="e.g. Replaced the capacitor and confirmed amp draw"
        ref={firstKey === 'action' ? first : undefined}
        error={errors.action}
        style={styles.actionInput}
        testID="fix-action"
      />

      <ListRow
        icon="layers-outline"
        title="Parts"
        subtitle={materialsText || 'None used'}
        onPress={() => setMaterials(!materials)}
        trailing={<Icon name={showMaterials ? 'chevron-up' : 'chevron-right'} size={20} tint={color.text.secondary} />}
      />
      {showMaterials ? (
        <View style={styles.root}>
          <SectionHeader title="Parts used" />
          {form.parts.map((part, index) => (
            <Animated.View key={part.key} entering={FadeIn.duration(180)} exiting={FadeOut.duration(120)} layout={layout} style={styles.rowCard}>
              <View style={styles.rowHead}>
                <Text variant="subhead" tone="secondary" style={styles.bold}>
                  {`Part ${index + 1}`}
                </Text>
                <IconButton icon="trash-can-outline" label={`Remove part ${index + 1}`} onPress={() => set({ parts: form.parts.filter((p) => p.key !== part.key) })} />
              </View>
              <View style={styles.pair}>
                <View style={styles.wide}>
                  <TextField
                    label="Part number"
                    {...rowError('parts', part.key, 'part_number')}
                    value={part.part_number}
                    onChangeText={(text) => set({ parts: form.parts.map((p) => (p.key === part.key ? { ...p, part_number: text } : p)) })}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    maxLength={fixLimits.partNumber}
                  />
                </View>
                <View style={styles.narrow}>
                  <TextField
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
                label="Description"
                value={part.description}
                onChangeText={(text) => set({ parts: form.parts.map((p) => (p.key === part.key ? { ...p, description: text } : p)) })}
                maxLength={fixLimits.partDescription}
                hint="Optional"
              />
            </Animated.View>
          ))}
          {form.parts.length < fixLimits.parts ? (
            <Button
              label="Add part"
              variant="ghost"
              icon="plus"
              onPress={() => set({ parts: [...form.parts, { key: rowKey(), part_number: '', description: '', quantity: '1' }] })}
              testID="add-part"
            />
          ) : null}

        </View>
      ) : null}

      <ListRow
        icon="snowflake"
        title="Refrigerant"
        subtitle={form.refrigerant.map(entry => entry.refrigerant.trim()).filter(Boolean).join(' · ') || 'None used'}
        onPress={() => setGas(!gas)}
        trailing={<Icon name={showGas ? 'chevron-up' : 'chevron-right'} size={20} tint={color.text.secondary} />}
      />
      {showGas ? (
        <View style={styles.root}>
          {form.refrigerant.map((entry, index) => (
            <Animated.View key={entry.key} entering={FadeIn.duration(180)} exiting={FadeOut.duration(120)} layout={layout} style={styles.rowCard}>
              <View style={styles.rowHead}>
                <Text variant="subhead" tone="secondary" style={styles.bold}>
                  {`Refrigerant ${index + 1}`}
                </Text>
                <IconButton icon="trash-can-outline" label={`Remove refrigerant ${index + 1}`} onPress={() => set({ refrigerant: form.refrigerant.filter((r) => r.key !== entry.key) })} />
              </View>
              <TextField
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
                <View style={styles.flex}>
                  <TextField
                    label="Recovered (lb)"
                    {...rowError('refrigerant', entry.key, 'recovered')}
                    value={entry.recovered}
                    onChangeText={(text) => set({ refrigerant: form.refrigerant.map((r) => (r.key === entry.key ? { ...r, recovered: text } : r)) })}
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </View>
                <View style={styles.flex}>
                  <TextField
                    label="Charged (lb)"
                    {...rowError('refrigerant', entry.key, 'charged')}
                    value={entry.charged}
                    onChangeText={(text) => set({ refrigerant: form.refrigerant.map((r) => (r.key === entry.key ? { ...r, charged: text } : r)) })}
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </View>
              </View>
            </Animated.View>
          ))}
          {form.refrigerant.length < fixLimits.refrigerant ? (
            <Button
              label="Add refrigerant"
              variant="ghost"
              icon="plus"
              onPress={() => set({ refrigerant: [...form.refrigerant, { key: rowKey(), refrigerant: form.unitRefrigerant ?? '', recovered: '0', charged: '0' }] })}
            />
          ) : null}
        </View>
      ) : null}

      {mode === 'repair' ? <TextField label="Service notes" value={form.notes} onChangeText={(text) => set({ notes: text })} multiline maxLength={fixLimits.notes} style={styles.actionInput} /> : null}
      <ListRow
        icon="notebook-outline"
        title={mode === 'repair' ? 'Fault codes' : 'Codes & notes'}
        subtitle={form.fault_codes.length ? form.fault_codes.join(' · ') : form.notes && mode !== 'repair' ? form.notes : undefined}
        onPress={() => setCodes(!codes)}
        trailing={<Icon name={showCodes ? 'chevron-up' : 'chevron-right'} size={20} tint={color.text.secondary} />}
      />
      {showCodes ? (
        <View style={styles.root}>
          <SectionHeader title="Fault codes" />
          {form.fault_codes.length > 0 ? (
            <View style={styles.codes}>
              {form.fault_codes.map((c) => (
                <Animated.View key={c} entering={FadeIn.duration(150)} exiting={FadeOut.duration(120)} layout={layout}>
                  <PressableScale
                    onPress={() => set({ fault_codes: form.fault_codes.filter((x) => x !== c) })}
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
                label="Add a fault code"
                value={code}
                ref={firstKey === 'fault_codes' ? first : undefined}
                error={errors.fault_codes}
                onChangeText={pendingCode => set({ pendingCode })}
                onSubmitEditing={addCode}
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={fixLimits.faultCode}
                returnKeyType="done"
                placeholder="e.g. E4"
              />
            </View>
            <Button label="Add" variant="secondary" onPress={addCode} disabled={!code.trim() || form.fault_codes.length >= fixLimits.faultCodes} style={styles.addButton} />
          </View>
          {mode !== 'repair' ? <TextField label="Service notes" value={form.notes} onChangeText={(text) => set({ notes: text })} multiline maxLength={fixLimits.notes} style={styles.actionInput} /> : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: space.lg },
  causeInput: { minHeight: 56, backgroundColor: color.bg.surface, borderColor: color.border.subtle },
  actionInput: { minHeight: 86, backgroundColor: color.bg.surface, borderColor: color.border.subtle },
  codes: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  code: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    minHeight: touch.min,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: color.bg.sunken,
  },
  tabular: { fontVariant: ['tabular-nums'] },
  addRow: { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm },
  addButton: { minHeight: 56 },
  flex: { flex: 1 },
  rowCard: { gap: space.md, padding: space.lg, borderRadius: radius.card, backgroundColor: color.bg.surface },
  rowHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginVertical: -space.sm },
  bold: { fontWeight: '700' },
  pair: { flexDirection: 'row', gap: space.md },
  wide: { flex: 2 },
  narrow: { flex: 1 },
});
