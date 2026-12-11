import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition, ReduceMotion } from 'react-native-reanimated';

import { Button, color, Icon, IconButton, ListRow, PressableScale, radius, SectionHeader, space, Text, TextField } from '@/ui';

import { refForParts } from './fixRecord';
import { fixLimits, rowKey, type FixErrors, type FixForm } from './fixForm';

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

export function FixRecordForm({ form, onChange, errors, symptom, symptomHint, mode = 'repair' }: Props) {
  const [code, setCode] = useState('');
  const [gas, setGas] = useState(false);
  const [materials, setMaterials] = useState(false);
  const [codes, setCodes] = useState(false);
  const materialsText = refForParts(form.parts.filter((part) => part.part_number.trim()).map((part) => ({ ...part, quantity: Number(part.quantity) })));
  const showMaterials = materials || !!errors.parts;
  const showGas = gas || !!errors.refrigerant;
  const set = (patch: Partial<FixForm>) => onChange({ ...form, ...patch });

  function addCode() {
    const value = code.trim().toUpperCase();
    if (value && !form.fault_codes.includes(value) && form.fault_codes.length < fixLimits.faultCodes) {
      set({ fault_codes: [...form.fault_codes, value] });
    }
    setCode('');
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
          {errors.parts ? (
            <Text variant="callout" tone="danger">
              {errors.parts}
            </Text>
          ) : null}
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
                    value={entry.recovered}
                    onChangeText={(text) => set({ refrigerant: form.refrigerant.map((r) => (r.key === entry.key ? { ...r, recovered: text } : r)) })}
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </View>
                <View style={styles.flex}>
                  <TextField
                    label="Charged (lb)"
                    value={entry.charged}
                    onChangeText={(text) => set({ refrigerant: form.refrigerant.map((r) => (r.key === entry.key ? { ...r, charged: text } : r)) })}
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </View>
              </View>
            </Animated.View>
          ))}
          {errors.refrigerant ? (
            <Text variant="callout" tone="danger">
              {errors.refrigerant}
            </Text>
          ) : null}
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
        trailing={<Icon name={codes ? 'chevron-up' : 'chevron-right'} size={20} tint={color.text.secondary} />}
      />
      {codes ? (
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
                onChangeText={setCode}
                onSubmitEditing={addCode}
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={fixLimits.faultCode}
                returnKeyType="done"
                placeholder="e.g. E4"
              />
            </View>
            <Button label="Add" variant="secondary" onPress={addCode} disabled={!code.trim()} style={styles.addButton} />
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
    minHeight: 44,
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
