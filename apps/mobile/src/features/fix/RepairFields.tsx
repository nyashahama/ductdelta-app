import { StyleSheet, View } from 'react-native';

import type { FixRecord } from '@/api/schemas';
import { Divider, space, Text } from '@/ui';

import { refForParts } from './fixRecord';

function Field({ label, value }: { label: string; value: string }) {
  return (
    <>
      <View style={styles.field}>
        <Text variant="subhead" tone="secondary" style={styles.label}>{label}</Text>
        <Text variant="subhead" selectable style={styles.value}>{value}</Text>
      </View>
      <Divider />
    </>
  );
}

export function RepairFields({ fix, includeCause = false }: { fix: FixRecord; includeCause?: boolean }) {
  return (
    <View>
      {includeCause && <Field label="Confirmed cause" value={fix.root_cause} />}
      <Field label="Work completed" value={fix.action} />
      {fix.parts_used.length ? <Field label="Parts" value={refForParts(fix.parts_used)} /> : null}
      {fix.fault_codes?.length ? <Field label="Fault codes" value={fix.fault_codes.join(' · ')} /> : null}
      {fix.refrigerant.map((entry, index) => (
        <Field key={`${entry.refrigerant}-${index}`} label={entry.refrigerant} value={`${entry.recovered_lb} lb recovered · ${entry.charged_lb} lb charged`} />
      ))}
      {fix.notes ? <Field label="Service notes" value={fix.notes} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { flexDirection: 'row', alignItems: 'baseline', gap: space.lg, minHeight: 54, paddingVertical: space.lg },
  label: { flex: 2 },
  value: { flex: 3, fontFamily: 'Geist-600', textAlign: 'right' },
});
