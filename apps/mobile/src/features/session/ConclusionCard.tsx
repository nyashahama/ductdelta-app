import * as Clipboard from 'expo-clipboard';
import { useIsFocused } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import type { Conclusion, StoredStepCard } from '@/api/schemas';
import { useSignedIn } from '@/auth/session';
import { commonText, readingText, visitText } from '@/messages';
import { color, Icon, IconButton, Meter, PressableScale, radius, Sheet, space, Text, touch, type IconName } from '@/ui';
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
  const { width, fontScale } = useWindowDimensions();
  const title = width / fontScale < 300 ? 'title3'
    : width < 360 || conclusion.cause.length > 60 ? 'title2' : 'display';
  const [showDetail, setShowDetail] = useState(false);
  const responses = [...steps].reverse();
  const measurement = responses.find((step) => (step.correctedBy ?? step.response)?.kind === 'reading');
  const observation = responses.find(step => (step.card.kind === 'inspect' || step.card.kind === 'ask')
    && step.response && step.response.kind !== 'skip');
  const answer = observation?.correctedBy ?? observation?.response;
  const question = observation?.card.kind === 'ask';
  const reading = measurement?.correctedBy ?? measurement?.response;
  const { tenant } = useSignedIn();
  const measurementSource = measurement?.card.citations.find(source => source.verified);
  const observationSource = question ? undefined : observation?.card.citations.find(source => source.verified);
  const hasFilterImage = /filter/i.test(conclusion.cause);
  const gauge = reading?.kind === 'reading'
    ? readingGauge(measurement?.card.expected, reading.quantity, reading.quantity.unit) : null;

  return (
    <View style={styles.root} testID="conclusion">
      {card ? <CardNotices card={card} /> : null}
      <PressableScale style={[styles.hero, hasFilterImage && styles.heroPhoto]} onPress={() => setShowDetail(true)}
        accessibilityRole="button" accessibilityLabel={visitText.suggestedDetails}>
        {hasFilterImage ? <Photo kind="filter" style={styles.photo} /> : null}
        <View style={styles.tag}>
          <Icon name="pulse" size={18} />
          <Text variant="smallStrong" chrome style={styles.evidenceLabel}>{visitText.suggestedCause}</Text>
          <Text variant="smallStrong" chrome tone="action">{commonText.details}</Text>
          <Icon name="chevron-right" size={18} tint={color.action.primary} />
        </View>
      </PressableScale>
      <View style={styles.titleBlock}>
        <Text variant={title} testID="conclusion-cause" accessibilityRole="header">{conclusion.cause}</Text>
        <Text variant="body" tone="secondary">{card?.instruction || visitText.checkCause}</Text>
      </View>
      <View>
        {reading?.kind === 'reading' ? <EvidenceRow icon="gauge" label={readingText.measured(responseText(reading, tenant.unit_system))} value={gauge?.status} onPress={onEvidence} /> : null}
        {observation && answer ? (
          <EvidenceRow icon={question ? 'comment-text-outline' : 'eye-outline'}
            label={question ? visitText.yourAnswer : observation.card.title} value={responseText(answer)}
            onPress={observationSource ? () => openCitation(observationSource) : onEvidence} preview={question} />
        ) : null}
        {gauge ? <EvidenceRow icon="book-open-page-variant-outline" label={readingText.expectedRange} value={rangeText(gauge.expected)} onPress={measurementSource ? () => openCitation(measurementSource) : onEvidence} /> : null}
      </View>
      <PressableScale accessibilityRole="button" testID="reject-conclusion" style={styles.alternative} onPress={onAlternative}>
        <Icon name="message-text-outline" size={20} tint={color.action.primary} />
        <Text variant="smallStrong" tone="action" style={styles.evidenceLabel}>{visitText.askAgain}</Text>
      </PressableScale>
      <Sheet visible={showDetail && focused} title={visitText.suggestedRepair} expanded testID="suggested-repair" onClose={() => setShowDetail(false)}>
        {card ? <CardNotices card={card} /> : null}
        <Text variant="headline">{conclusion.cause}</Text>
        <Text variant="body">{conclusion.action}</Text>
        {conclusion.parts ? <SuggestedParts parts={conclusion.parts} /> : null}
        {card ? <Citations card={card} /> : null}
        <View style={styles.confidence}>
          <Text variant="subhead" tone="secondary">{visitText.confidenceValue(percent(conclusion.confidence))}</Text>
          <Meter value={conclusion.confidence} label={visitText.confidence} tone={card?.unverified_claims ? 'unverified' : 'brand'} />
        </View>
      </Sheet>
    </View>
  );
}

type SuggestedPart = NonNullable<Conclusion['parts']>[number];

function SuggestedParts({ parts }: { parts: SuggestedPart[] }) {
  const [copy, setCopy] = useState<{ part: SuggestedPart; state: 'pending' | 'copied' | 'failed' } | null>(null);

  async function copyNumber(part: SuggestedPart) {
    setCopy({ part, state: 'pending' });
    const copied = await Clipboard.setStringAsync(part.part_number, { android: { isSensitive: true } }).catch(() => false);
    setCopy({ part, state: copied ? 'copied' : 'failed' });
  }

  return parts.map((part, index) => {
    const status = copy?.part === part ? copy.state : null;
    return (
      <View key={`${part.part_number}-${index}`} style={[styles.evidence, styles.part]}>
        <View style={styles.evidenceLabel}>
          <Text variant="subhead" style={styles.bold} selectable>{part.part_number}</Text>
          {status === 'copied' || status === 'failed' ? (
            <Text variant="footnote" tone={status === 'copied' ? 'verified' : 'danger'} accessibilityLiveRegion="polite">
              {status === 'copied' ? visitText.partCopied : visitText.partCopyFailed}
            </Text>
          ) : null}
          {part.description ? <Text variant="subhead" tone="secondary">{part.description}</Text> : null}
        </View>
        <IconButton icon={status === 'copied' ? 'check' : 'content-copy'} tone="tinted"
          label={commonText.copyPartNumber(part.part_number)} disabled={copy?.state === 'pending'} onPress={() => void copyNumber(part)} />
      </View>
    );
  });
}

function EvidenceRow({ icon, label, value, onPress, preview }: {
  icon: IconName; label: string; value?: string | null; onPress: () => void; preview?: boolean;
}) {
  return (
    <PressableScale accessibilityRole="button" accessibilityLabel={[label, value].filter(Boolean).join(', ')} style={styles.evidence} onPress={onPress}>
      <Icon name={icon} tint={color.action.primary} size={20} />
      <Text variant="subhead" style={[styles.evidenceLabel, styles.bold]}>{label}</Text>
      {value ? <Text variant="subhead" tone="secondary" numberOfLines={preview ? 2 : undefined} align="right" style={styles.evidenceValue}>{value}</Text> : null}
      <Icon name="chevron-right" tint={color.text.secondary} size={18} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  root: { gap: 12 },
  hero: { borderRadius: radius.button, overflow: 'hidden' },
  photo: { ...StyleSheet.absoluteFill },
  tag: { flexDirection: 'row', gap: 6, alignItems: 'center', backgroundColor: color.bg.surface, minHeight: touch.min, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.button },
  heroPhoto: { minHeight: 180, padding: space.md },
  confidence: { gap: space.sm },
  bold: { fontFamily: 'Geist-600' },
  titleBlock: { gap: 5, paddingBottom: 4 },
  evidence: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 60, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.border.subtle },
  part: { alignItems: 'flex-start', paddingVertical: 6 },
  evidenceLabel: { flex: 1 },
  evidenceValue: { flexShrink: 1, maxWidth: '48%' },
  alternative: { flexDirection: 'row', minHeight: touch.min, gap: 10, alignItems: 'center' },
});
