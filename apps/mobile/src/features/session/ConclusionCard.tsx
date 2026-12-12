import { useIsFocused } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { Conclusion, StoredStepCard } from '@/api/schemas';
import { useSignedIn } from '@/auth/session';
import { color, Icon, Meter, PressableScale, Sheet, Text, touch, type IconName } from '@/ui';
import { percent } from '@/ui/format';
import { Photo } from '@/ui/Photo';

import type { StepRecord } from './model';
import { rangeText } from './ReadingInstrument';
import { CardNotices, Citations, openCitation } from './StepCardView';
import { responseText } from './StepHistory';
import { readingGauge } from './units';

type Props = {
  conclusion: Conclusion;
  card: StoredStepCard | null;
  steps: StepRecord[];
  onEvidence: () => void;
  onAlternative: () => void;
};

export function ConclusionCard({ conclusion, card, steps, onEvidence, onAlternative }: Props) {
  const focused = useIsFocused();
  const [showDetail, setShowDetail] = useState(false);
  const responses = [...steps].reverse();
  const measurement = responses.find((step) => (step.correctedBy ?? step.response)?.kind === 'reading');
  const observation = responses.find((step) => step.card.kind === 'inspect' && step.response && step.response.kind !== 'skip');
  const reading = measurement?.correctedBy ?? measurement?.response;
  const { tenant } = useSignedIn();
  const measurementSource = measurement?.card.citations.find(source => source.verified);
  const observationSource = observation?.card.citations.find(source => source.verified);
  const hasFilterImage = /filter/i.test(conclusion.cause);
  const gauge = reading?.kind === 'reading'
    ? readingGauge(measurement?.card.expected, reading.quantity, reading.quantity.unit) : null;

  return (
    <View style={styles.root} testID="conclusion">
      {card ? <CardNotices card={card} /> : null}
      <PressableScale style={[styles.hero, hasFilterImage && styles.heroPhoto]} onPress={() => setShowDetail(true)} accessibilityRole="button" accessibilityLabel="Details about the suggested cause">
        {hasFilterImage ? <Photo kind="filter" style={styles.photo} /> : null}
        <View style={styles.tag}><Icon name="pulse" size={16} /><Text variant="footnote" style={styles.bold}>Suggested cause</Text></View>
      </PressableScale>
      <View style={styles.titleBlock}>
        <Text variant="display" testID="conclusion-cause" accessibilityRole="header">{conclusion.cause}</Text>
        <Text variant="body" tone="secondary">{card?.instruction || 'Review this finding and confirm the cause before closing.'}</Text>
      </View>
      <View>
        {reading?.kind === 'reading' ? <EvidenceRow icon="gauge" label={`${responseText(reading, tenant.unit_system)} measured`} value={gauge?.status} onPress={onEvidence} /> : null}
        {observation ? <EvidenceRow icon="eye-outline" label={observation.card.title} value={responseText(observation.correctedBy ?? observation.response)} onPress={observationSource ? () => openCitation(observationSource) : onEvidence} /> : null}
        {gauge ? <EvidenceRow icon="book-open-page-variant-outline" label="Expected range" value={rangeText(gauge.expected)} onPress={measurementSource ? () => openCitation(measurementSource) : onEvidence} /> : null}
      </View>
      <PressableScale accessibilityRole="button" testID="reject-conclusion" style={styles.alternative} onPress={onAlternative}>
        <Icon name="message-text-outline" size={20} tint={color.action.primary} />
        <Text variant="subhead" tone="action" style={styles.bold}>Ask for another check</Text>
      </PressableScale>
      <Sheet visible={showDetail && focused} title={conclusion.cause} subtitle="Suggested cause" onClose={() => setShowDetail(false)}>
        <Text variant="subhead" tone="secondary">{`${percent(conclusion.confidence)} confidence`}</Text>
        <Meter value={conclusion.confidence} label="Confidence" tone="verified" />
        <Text variant="body">{conclusion.action}</Text>
        {conclusion.parts?.map((part) => (
          <EvidenceRow key={part.part_number} icon="package-variant-closed" label={part.part_number} value={part.description} />
        ))}
        {card ? <Citations card={card} /> : null}
      </Sheet>
    </View>
  );
}

function EvidenceRow({ icon, label, value, onPress }: { icon: IconName; label: string; value?: string | null; onPress?: () => void }) {
  const content = (
    <>
      <Icon name={icon} tint={color.action.primary} size={20} />
      <Text variant="subhead" style={[styles.evidenceLabel, styles.bold]}>{label}</Text>
      {value ? <Text variant="subhead" tone="secondary" align="right" style={styles.evidenceValue}>{value}</Text> : null}
      {onPress ? <Icon name="chevron-right" tint={color.text.secondary} size={18} /> : null}
    </>
  );
  return onPress ? (
    <PressableScale accessibilityRole="button" accessibilityLabel={[label, value].filter(Boolean).join(', ')} style={styles.evidence} onPress={onPress}>
      {content}
    </PressableScale>
  ) : <View style={styles.evidence}>{content}</View>;
}

const styles = StyleSheet.create({
  root: { gap: 12 },
  hero: { alignSelf: 'stretch', borderRadius: 21, overflow: 'hidden', padding: 15, alignItems: 'flex-start' },
  photo: { ...StyleSheet.absoluteFill },
  tag: { flexDirection: 'row', gap: 6, alignItems: 'center', backgroundColor: color.bg.canvas, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 9 },
  heroPhoto: { minHeight: 180 },
  bold: { fontFamily: 'Geist-600' },
  titleBlock: { gap: 5, paddingBottom: 4 },
  evidence: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 60, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.border.subtle },
  evidenceLabel: { flex: 1 },
  evidenceValue: { flexShrink: 1, maxWidth: '48%' },
  alternative: { flexDirection: 'row', minHeight: touch.min, gap: 10, alignItems: 'center' },
});
