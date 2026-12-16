import { useEffect, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition, ReduceMotion } from 'react-native-reanimated';

import type { Conclusion } from '@/api/schemas';
import { assetText, commonText, repairText } from '@/messages';
import { Button, color, Icon, IconButton, PressableScale, radius, SectionHeader, space, Text, TextField, touch, type } from '@/ui';
import { useNewEntry } from '@/ui/useNewEntry';

import { RepairSection, type useRepairScroll } from './RepairSection';
import { enteredCodes, faultCodeError, fixLimits, remainingFixErrors, rowKey, selectService, type FixErrors, type FixForm, type PartRow, type RefrigerantRow } from './fixForm';
import type { FormChange } from './useRepairEntry';

type Props = {
  followUp?: ReactNode;
  form: FixForm;
  suggestedParts?: Conclusion['parts'];
  measured?: boolean;
  busy?: boolean;
  scroll: ReturnType<typeof useRepairScroll>;
  onChange: (change: FormChange) => void;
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

export function FixRecordForm({ form, followUp, suggestedParts, measured, busy = false, onChange: set, scroll, errors: submitted, symptom, symptomHint, mode = 'repair' }: Props) {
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
  const unverified = form.service_result === 'unverified';
  const readingSuffices = measured && !unverified;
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

  function rowLabel(section: 'parts' | 'refrigerant', index: number, label: string) {
    if (form[section].length === 1) return { label };
    const name = section === 'parts' ? repairText.partField : repairText.refrigerantField;
    return { label, accessibilityLabel: name(label, index + 1) };
  }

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
  const materialsText = form.parts.length > 1 ? repairText.partEntries(form.parts.length)
    : !part ? repairText.noneUsed : !part.part_number.trim() ? repairText.needPart
      : [part.quantity.trim(), part.part_number.trim()].filter(Boolean).join(' × ');
  const gasText = form.refrigerant.length > 1 ? repairText.gasEntries(form.refrigerant.length)
    : form.refrigerant[0]?.refrigerant.trim() || (form.refrigerant.length ? repairText.needType : repairText.noneUsed);
  const faultCodes = enteredCodes(form);
  const codeError = faultCodeError(faultCodes);
  const nextCode = useNewEntry(form.fault_codes.length, reveal, !!codeError);
  const details = [
    faultCodes.length > 1 ? repairText.codeCount(faultCodes.length) : faultCodes[0],
    mode !== 'repair' && form.notes.trim() ? repairText.notesAdded : null,
  ].filter(Boolean).join(' · ');
  function changePart(key: string, patch: Partial<PartRow>) {
    set(current => ({ parts: current.parts.map(p => p.key === key ? { ...p, ...patch } : p) }));
  }

  function addPart(part?: Pick<PartRow, 'part_number' | 'description'>) {
    set(({ parts }) => parts.length < fixLimits.parts
      ? { parts: [...parts, { key: rowKey(), part_number: part?.part_number ?? '', description: part?.description ?? '', quantity: '' }] }
      : null);
  }

  function changeGas(key: string, patch: Partial<RefrigerantRow>) {
    set(current => ({ refrigerant: current.refrigerant.map(row => row.key === key ? { ...row, ...patch } : row) }));
  }

  function addGas() {
    set(({ refrigerant, unitRefrigerant }) => refrigerant.length < fixLimits.refrigerant
      ? { refrigerant: [...refrigerant, { key: rowKey(), refrigerant: unitRefrigerant ?? '', recovered: '0', charged: '0' }] }
      : null);
  }

  function addCode() {
    if (busy) return;
    set(current => {
      const values = enteredCodes(current);
      return current.pendingCode?.trim() && !faultCodeError(values) ? { fault_codes: values, pendingCode: '' } : null;
    });
  }

  function removeCode(index: number, value: string) {
    set(({ fault_codes }) => {
      const target = fault_codes[index] === value ? index : fault_codes.indexOf(value);
      return target >= 0 ? { fault_codes: fault_codes.filter((_, i) => i !== target) } : null;
    });
  }

  return (
    <View style={styles.root}>
      {symptom !== 'hidden' ? (
        <TextField
          editable={!busy}
          label={commonText.symptom}
          value={form.symptom}
          onChangeText={(text) => set({ symptom: text })}
          multiline
          maxLength={fixLimits.symptom}
          hint={symptom === 'optional' ? (symptomHint ?? commonText.optional) : undefined}
          {...(firstKey === 'symptom' ? invalid : {})}
          error={errors.symptom}
          testID="fix-symptom"
        />
      ) : null}
      <TextField
        editable={!busy}
        label={commonText.confirmedCause}
        numberOfLines={previewLines}
        value={form.root_cause}
        onChangeText={(text) => set({ root_cause: text })}
        multiline
        maxLength={fixLimits.root_cause}
        placeholder={errors.root_cause ? undefined : repairText.causeExample}
        {...(firstKey === 'root_cause' ? invalid : {})}
        error={errors.root_cause}
        style={styles.causeInput}
        testID="fix-root-cause"
      />
      <TextField
        editable={!busy}
        label={commonText.completed}
        numberOfLines={previewLines}
        value={form.action}
        onChangeText={(text) => set({ action: text })}
        multiline
        maxLength={fixLimits.action}
        placeholder={errors.action ? undefined : repairText.actionExample}
        {...(firstKey === 'action' ? invalid : {})}
        error={errors.action}
        style={errors.action ? styles.causeInput : styles.actionInput}
        testID="fix-action"
      />

      <View ref={firstKey === 'service_result' ? firstField : undefined} style={styles.results}>
        <Text variant="smallStrong">{repairText.serviceResult}</Text>
        {mode === 'edit' && <Text variant="footnote" tone="secondary">{repairText.confirmService}</Text>}
        {(['restored', 'unverified'] as const).map(result => {
          const checked = form.service_result === result;
          return <PressableScale key={result} testID={`service-${result}`} accessibilityRole="radio"
            accessibilityLabel={repairText.serviceResults[result]} aria-checked={checked} disabled={busy}
            style={[styles.result, checked && styles.selectedResult]}
            onPress={() => set(current => selectService(current, result))}>
            <Icon name={checked ? 'radiobox-marked' : 'radiobox-blank'} size={24} tint={checked ? color.action.primary : color.text.muted} />
            <Text variant="bodyStrong" style={{ flex: 1 }}>{repairText.serviceResults[result]}</Text>
          </PressableScale>;
        })}
        {errors.service_result ? <Text variant="footnote" tone="danger" accessibilityLiveRegion="polite">{errors.service_result}</Text> : null}
        {unverified && mode !== 'edit' && <>
          <Text variant="callout" tone="secondary">{repairText.unfinished}</Text>
          {followUp}
        </>}
      </View>
      {(mode !== 'edit' || !!form.service_result || form.verification !== undefined) && <TextField
        label={repairText.verification}
        value={form.verification ?? ''}
        onChangeText={verification => set({ verification })}
        maxLength={500}
        multiline
        hint={unverified ? repairText.unverifiedReason : readingSuffices ? repairText.verificationOptional
          : form.service_result === 'restored' ? repairText.testResult : repairText.verificationHint}
        {...(firstKey === 'verification' ? invalid : {})}
        error={readingSuffices && !form.verification?.trim() ? undefined : errors.verification}
        testID="fix-verification"
      />}

      <RepairSection
        icon="layers-outline"
        title={commonText.parts}
        subtitle={materialsText}
        {...materials}
        reveal={reveal}
      >
        <View style={styles.root}>
          <SectionHeader title={commonText.partsUsed} />
          {suggestedParts?.map((part, index) => (
            <Button key={index} variant="secondary" label={repairText.usedPart(part.part_number)}
              disabled={busy || form.parts.length >= fixLimits.parts || form.parts.some(p => p.part_number === part.part_number)}
              onPress={() => addPart(part)} />
          ))}
          {form.parts.map((part, index) => (
            <View key={part.key} ref={index === form.parts.length - 1 ? lastPart : undefined} style={styles.rowCard}>
              <View style={styles.rowHead}>
                <Text variant="subhead" tone="secondary" style={styles.bold}>
                  {repairText.numberedPart(index + 1)}
                </Text>
                <IconButton disabled={busy} icon="trash-can-outline" label={repairText.removePart(index + 1)} onPress={() => set(({ parts }) => ({ parts: parts.filter(p => p.key !== part.key) }))} />
              </View>
              <View style={styles.pair}>
                <View style={column}>
                  <TextField
                    editable={!busy}
                    {...rowLabel('parts', index, commonText.partNumber)}
                    {...rowError('parts', part.key, 'part_number')}
                    value={part.part_number}
                    onChangeText={(text) => changePart(part.key, { part_number: text })}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    maxLength={fixLimits.partNumber}
                  />
                </View>
                <View style={column}>
                  <TextField
                    editable={!busy}
                    {...rowLabel('parts', index, repairText.quantity)}
                    {...rowError('parts', part.key, 'quantity')}
                    value={part.quantity}
                    onChangeText={(text) => changePart(part.key, { quantity: text })}
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </View>
              </View>
              <TextField
                editable={!busy}
                {...rowLabel('parts', index, commonText.description)}
                value={part.description}
                onChangeText={(text) => changePart(part.key, { description: text })}
                maxLength={fixLimits.partDescription}
                hint={commonText.optional}
              />
            </View>
          ))}
          {form.parts.length < fixLimits.parts ? (
            <Button
              disabled={busy}
              label={repairText.addPart}
              variant="ghost"
              icon="plus"
              onPress={() => addPart()}
              testID="add-part"
            />
          ) : null}
        </View>
      </RepairSection>

      <RepairSection
        icon="snowflake"
        title={commonText.refrigerant}
        subtitle={gasText}
        {...gas}
        reveal={reveal}
      >
        <View style={styles.root}>
          {form.refrigerant.map((entry, index) => (
            <View key={entry.key} ref={index === form.refrigerant.length - 1 ? lastGas : undefined} style={styles.rowCard}>
              <View style={styles.rowHead}>
                <Text variant="subhead" tone="secondary" style={styles.bold}>
                  {repairText.numberedGas(index + 1)}
                </Text>
                <IconButton disabled={busy} icon="trash-can-outline" label={repairText.removeGas(index + 1)} onPress={() => set(({ refrigerant }) => ({ refrigerant: refrigerant.filter(row => row.key !== entry.key) }))} />
              </View>
              <TextField
                editable={!busy}
                {...rowLabel('refrigerant', index, commonText.type)}
                maxLength={20}
                {...rowError('refrigerant', entry.key, 'refrigerant')}
                value={entry.refrigerant}
                onChangeText={(text) => changeGas(entry.key, { refrigerant: text })}
                autoCapitalize="characters"
                autoCorrect={false}
                placeholder={assetText.exampleGas}
              />
              <View style={styles.pair}>
                <View style={column}>
                  <TextField
                    editable={!busy}
                    {...rowLabel('refrigerant', index, repairText.recoveredLb)}
                    {...rowError('refrigerant', entry.key, 'recovered')}
                    value={entry.recovered}
                    onChangeText={(text) => changeGas(entry.key, { recovered: text })}
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </View>
                <View style={column}>
                  <TextField
                    editable={!busy}
                    {...rowLabel('refrigerant', index, repairText.chargedLb)}
                    {...rowError('refrigerant', entry.key, 'charged')}
                    value={entry.charged}
                    onChangeText={(text) => changeGas(entry.key, { charged: text })}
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
              label={repairText.addGas}
              variant="ghost"
              icon="plus"
              onPress={addGas}
            />
          ) : null}
        </View>
      </RepairSection>

      {mode === 'repair' ? <TextField editable={!busy} label={commonText.serviceNotes} value={form.notes} onChangeText={(text) => set({ notes: text })} multiline maxLength={fixLimits.notes} style={styles.actionInput} /> : null}
      <RepairSection
        icon="notebook-outline"
        title={mode === 'repair' ? commonText.faultCodes : repairText.codesAndNotes}
        subtitle={details}
        {...codes}
        reveal={reveal}
      >
        <View style={styles.root}>
          {mode !== 'repair' ? <SectionHeader title={commonText.faultCodes} /> : null}
          {form.fault_codes.length > 0 ? (
            <View style={styles.codes}>
              {form.fault_codes.map((c, index) => (
                <Animated.View key={`${index}-${c}`} style={styles.codeWrap} entering={FadeIn.duration(150)} exiting={FadeOut.duration(120)} layout={layout}>
                  <PressableScale
                    disabled={busy}
                    onPress={() => removeCode(index, c)}
                    accessibilityRole="button"
                    accessibilityLabel={repairText.removeCode(c)}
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
          <View ref={nextCode} style={styles.addRow}>
            <View style={styles.flex}>
              <TextField
                editable={!busy}
                label={repairText.addCode}
                value={code}
                {...(firstKey === 'fault_codes' ? invalid : {})}
                error={codeError}
                onChangeText={pendingCode => set({ pendingCode })}
                onSubmitEditing={addCode}
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="done"
                placeholder={repairText.exampleCode}
              />
            </View>
            <Button label={commonText.add} variant="secondary" onPress={addCode} disabled={busy || !code.trim() || !!codeError} style={styles.addButton} />
          </View>
          {mode !== 'repair' ? <TextField editable={!busy} label={commonText.serviceNotes} value={form.notes} onChangeText={(text) => set({ notes: text })} multiline maxLength={fixLimits.notes} style={styles.actionInput} /> : null}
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
  results: { gap: space.sm },
  result: {
    flexDirection: 'row', gap: space.sm, alignItems: 'center', minHeight: touch.min,
    paddingVertical: space.sm, paddingHorizontal: space.md, borderRadius: radius.card, borderWidth: 1, borderColor: color.border.subtle,
  },
  selectedResult: { borderColor: color.action.primary, backgroundColor: color.action.secondaryBg },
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
