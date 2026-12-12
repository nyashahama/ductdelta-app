import { StyleSheet, View } from 'react-native';

import { Divider, space, Text } from '@/ui';
import { useWorkTime } from '@/ui/useWorkTime';

import type { VisitEntry } from './visitEvidence';

export function VisitNotes({ entries }: { entries: VisitEntry[] }) {
  const { dateTime } = useWorkTime();
  if (entries.length === 0) return null;
  return (
    <View style={styles.list} testID="visit-notes">
      <Text variant="kicker" tone="secondary" accessibilityRole="header">Notes and evidence</Text>
      {entries.map(entry => (
        <View key={entry.id} style={styles.entry}>
          <Divider />
          <Text variant="footnote" tone={entry.pending ? 'action' : 'secondary'}>
            {[dateTime(entry.at), entry.pending && 'Saved on this phone'].filter(Boolean).join(' · ')}
          </Text>
          <Text variant="bodyStrong">{entry.title}</Text>
          {entry.detail ? <Text variant="body" selectable>{entry.detail}</Text> : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: space.md, paddingVertical: space.md },
  entry: { gap: space.xs },
});
