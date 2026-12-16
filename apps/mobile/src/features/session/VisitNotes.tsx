import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { issuePreview } from '@/features/jobs/day';
import { commonText, syncText, visitText } from '@/messages';
import { Button, Divider, space, Text } from '@/ui';
import { useWorkTime } from '@/ui/useWorkTime';

import type { VisitEntry } from './visitEvidence';
import { VisitPhoto } from './VisitPhoto';

export function VisitIssue({ text, equipment, serial }: { text: string; equipment?: string | null; serial?: string | null }) {
  const [expanded, setExpanded] = useState(false);
  const preview = issuePreview(text);
  return (
    <View style={styles.entry} testID="visit-issue">
      <Text variant="kicker" tone="secondary" accessibilityRole="header">{commonText.reportedSymptom}</Text>
      <Text selectable>{expanded ? text : preview}</Text>
      {text !== preview ? (
        <Button label={expanded ? commonText.showLess : visitText.showSymptom} variant="quiet" onPress={() => setExpanded(!expanded)} />
      ) : null}
      {equipment ? <Text variant="footnote" tone="secondary" selectable>{equipment}</Text> : null}
      {serial ? (
        <View style={styles.serial}>
          <Text variant="footnote" tone="secondary">{commonText.serial}</Text>
          <Text variant="footnote" selectable>{serial}</Text>
        </View>
      ) : null}
    </View>
  );
}

export function VisitNotes({ entries }: { entries: VisitEntry[] }) {
  const { zonedDateTime } = useWorkTime();
  if (entries.length === 0) return null;
  // The log is newest first. Number photos in capture order.
  const ids = entries.filter(entry => entry.photo?.kind === 'visit').map(entry => entry.id).reverse();
  const series = new Map(ids.map((id, index) => [id, { ids, index }]));
  return (
    <View style={styles.list} testID="visit-notes">
      <Text variant="kicker" tone="secondary" accessibilityRole="header">{visitText.evidence}</Text>
      {entries.map(entry => (
        <View key={entry.id} style={styles.entry}>
          <Divider />
          <Text variant="footnote" tone={entry.pending ? 'action' : 'secondary'}>
            {[zonedDateTime(entry.at), entry.pending && syncText.savedOnPhone].filter(Boolean).join(' · ')}
          </Text>
          {!entry.photo || entry.photo.count > 1 ? <Text variant="bodyStrong">{entry.title}</Text> : null}
          {entry.detail ? <Text variant="body" selectable>{entry.detail}</Text> : null}
          {entry.photo ? <VisitPhoto eventId={entry.id} {...entry.photo} series={ids.length > 1 ? series.get(entry.id) : undefined} /> : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: space.md, paddingVertical: space.md },
  entry: { gap: space.xs },
  serial: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.sm },
});
