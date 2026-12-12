import { StyleSheet, View } from 'react-native';

import { Divider, space, Text } from '@/ui';
import { useWorkTime } from '@/ui/useWorkTime';

import type { VisitEntry } from './visitEvidence';
import { VisitPhoto } from './VisitPhoto';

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
          {!entry.photo || entry.photo.count > 1 ? <Text variant="bodyStrong">{entry.title}</Text> : null}
          {entry.detail ? <Text variant="body" selectable>{entry.detail}</Text> : null}
          {entry.photo ? <VisitPhoto eventId={entry.id} {...entry.photo} /> : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: space.md, paddingVertical: space.md },
  entry: { gap: space.xs },
});
