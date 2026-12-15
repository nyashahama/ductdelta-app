import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ReadingSheet } from '@/features/session/ReadingSheet';
import { readingInputText, unitLabel } from '@/features/session/units';
import { repairText } from '@/messages';
import { Button, color, Icon, PressableScale, Text } from '@/ui';

import type { Evidence } from './RepairEvidence';

type Props = {
  evidence: Evidence;
  after: number | null;
  changeAfter: (value: number | null) => void;
  busy: boolean;
};

export function FollowUpReading({ evidence, after, changeAfter, busy }: Props) {
  const [rechecking, setRechecking] = useState(false);
  const [removed, setRemoved] = useState<number | null>(null);
  return (
    <View style={styles.recheck}>
      <PressableScale accessibilityRole="button" testID="recheck" disabled={busy} style={styles.evidence}
        onPress={() => setRechecking(true)}>
        <Icon name="gauge" size={22} tint={color.action.onSecondary} />
        <View style={styles.flex}>
          <Text variant="headline" style={styles.blue}>{repairText.readingBefore(readingInputText(evidence.quantity.value), unitLabel(evidence.quantity.unit))}</Text>
          <Text variant="footnote" style={styles.blue}>
            {after === null ? repairText.addFollowUp : repairText.readingAfter(readingInputText(after), unitLabel(evidence.quantity.unit))}
          </Text>
        </View>
        <Icon name="chevron-right" size={18} tint={color.action.onSecondary} />
      </PressableScale>
      {after !== null ? (
        <Button variant="quiet" label={repairText.removeFollowUp} disabled={busy} onPress={() => { setRemoved(after); changeAfter(null); }} />
      ) : removed !== null ? (
        <Button variant="quiet" label={repairText.restoreFollowUp} disabled={busy} onPress={() => changeAfter(removed)} />
      ) : null}
      {rechecking && <ReadingSheet visible card={evidence.card} title={repairText.afterRepair}
        context={evidence.card.title} fixedUnit={evidence.quantity.unit}
        initial={after !== null ? { unit: evidence.quantity.unit, value: after } : null}
        onClose={() => setRechecking(false)}
        onSubmit={(quantity) => { changeAfter(quantity.value); setRechecking(false); }} />}
    </View>
  );
}

const styles = StyleSheet.create({
  recheck: { gap: 4 },
  blue: { color: color.action.onSecondary },
  evidence: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, backgroundColor: color.action.secondaryBg, borderRadius: 15, minHeight: 65 },
  flex: { flex: 1 },
});
