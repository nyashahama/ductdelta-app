import { StyleSheet, View } from 'react-native';

import type { FixRecord } from '@/api/schemas';
import { commonText, repairText } from '@/messages';
import { Divider, space, Text } from '@/ui';

import { refForParts } from './fixRecord';

function Field({ label, value }: { label: string; value: string }) {
  return (
    <>
      <View style={styles.field}>
        <Text variant="footnote" tone="secondary">{label}</Text>
        <Text variant="bodyStrong" selectable>{value}</Text>
      </View>
      <Divider />
    </>
  );
}

export function RepairFields({ fix, includeCause = false }: { fix: FixRecord; includeCause?: boolean }) {
  return (
    <View>
      {includeCause && <Field label={commonText.confirmedCause} value={fix.root_cause} />}
      <Field label={commonText.completed} value={fix.action} />
      {fix.parts_used.length ? <Field label={commonText.parts} value={refForParts(fix.parts_used)} /> : null}
      {fix.fault_codes?.length ? <Field label={commonText.faultCodes} value={fix.fault_codes.join(' · ')} /> : null}
      {fix.refrigerant.map((entry, index) => (
        <Field key={`${entry.refrigerant}-${index}`} label={entry.refrigerant} value={repairText.gasAmounts(entry.recovered_lb, entry.charged_lb)} />
      ))}
      {fix.notes ? <Field label={commonText.serviceNotes} value={fix.notes} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: space.xs, paddingVertical: space.lg },
});
