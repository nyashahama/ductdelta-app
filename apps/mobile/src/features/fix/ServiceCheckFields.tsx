import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { repairText } from '@/messages';
import { color, Icon, PressableScale, radius, space, Text, TextField, touch } from '@/ui';

import type { useRepairScroll } from './RepairSection';
import { fixLimits, selectService, type FixErrors, type FixForm } from './fixForm';
import type { FormChange } from './useRepairEntry';

type Props = {
  form: FixForm;
  followUp?: ReactNode;
  onChange: (change: FormChange) => void;
  measured?: boolean;
  busy?: boolean;
  editing?: boolean;
  invalid?: ReturnType<typeof useRepairScroll>['invalid'];
  errors: FixErrors;
};

export function ServiceCheckFields({ form, onChange: set, followUp, measured, busy, editing, invalid, errors }: Props) {
  const firstKey = Object.keys(errors)[0];
  const unverified = form.service_result === 'unverified';
  const readingSuffices = measured && !unverified;
  return <>
    <View ref={firstKey === 'service_result' ? invalid?.fieldRef : undefined} style={styles.results}>
      <Text variant="smallStrong">{repairText.serviceResult}</Text>
      {editing && <Text variant="footnote" tone="secondary">{repairText.confirmService}</Text>}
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
      {unverified && !editing && <>
        <Text variant="callout" tone="secondary">{repairText.unfinished}</Text>
        {followUp}
      </>}
    </View>
    {(!editing || !!form.service_result || form.verification !== undefined) && <TextField
      label={repairText.verification}
      value={form.verification ?? ''}
      onChangeText={verification => set({ verification })}
      maxLength={fixLimits.verification}
      multiline
      hint={unverified ? repairText.unverifiedReason : readingSuffices ? repairText.verificationOptional
        : form.service_result === 'restored' ? repairText.testResult : repairText.verificationHint}
      {...(firstKey === 'verification' ? invalid : {})}
      error={readingSuffices && !form.verification?.trim() ? undefined : errors.verification}
      testID="fix-verification"
    />}
  </>;
}

const styles = StyleSheet.create({
  results: { gap: space.sm },
  result: {
    flexDirection: 'row', gap: space.sm, alignItems: 'center', minHeight: touch.min,
    paddingVertical: space.sm, paddingHorizontal: space.md, borderRadius: radius.card, borderWidth: 1, borderColor: color.border.subtle,
  },
  selectedResult: { borderColor: color.action.primary, backgroundColor: color.action.secondaryBg },
});
