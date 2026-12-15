import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { Tenant } from '@/api/schemas';
import { useSignedIn } from '@/auth/session';
import { commonText, mutationText, visitText } from '@/messages';
import { Button, color, Icon, PressableScale, space, Text, touch } from '@/ui';
import { quantityText, skipReasonLabels } from '@/ui/format';

import type { Response, StepRecord } from './model';
import { stepKindLook } from './StepCardView';
import { VisitPhoto } from './VisitPhoto';

export function responseText(response: Response | null, system?: Tenant['unit_system']): string {
  if (!response) {
    return visitText.noAnswer;
  }
  switch (response.kind) {
    case 'reading':
      return quantityText(response.quantity, system);
    case 'answer':
      return [response.choice, response.text].filter(Boolean).join(' · ') || visitText.answered;
    case 'skip':
      return visitText.skipped(skipReasonLabels[response.reason as keyof typeof skipReasonLabels] ?? response.reason);
    case 'photo':
      return visitText.photoAdded;
    case 'voice':
      return response.text ? `“${response.text}”` : mutationText.voiceAnswer;
  }
}

/** Earlier steps, newest first, with a way to correct the last answer. */
export function StepHistory({ steps, correctableSeq, onCorrect }: {
  steps: StepRecord[]; correctableSeq?: number | null; onCorrect?: () => void;
}) {
  const { tenant } = useSignedIn();
  const [open, setOpen] = useState(false);
  const answered = steps.filter((s) => s.response).reverse();
  if (answered.length === 0) {
    return null;
  }
  const shown = open ? answered : answered.slice(0, 2);
  return (
    <View style={styles.root} testID="step-history">
      <Text variant="kicker" tone="secondary" accessibilityRole="header">
        {visitText.earlierSteps}
      </Text>
      {shown.map((step) => {
        const look = stepKindLook[step.card.kind];
        const effective = step.correctedBy ?? step.response;
        const previous = step.earlier.at(-1);
        return (
          <View key={step.card.seq} style={styles.row}>
            <View style={styles.number}>
              <Text variant="footnote" tone="secondary" style={styles.bold}>
                {step.card.step_number}
              </Text>
            </View>
            <View style={styles.text}>
              <Text variant="subhead" tone="secondary">
                {step.card.title}
              </Text>
              {effective?.kind === 'photo' ? (
                <VisitPhoto eventId={effective.eventId} kind="step" />
              ) : <View style={styles.answer}>
                <View style={styles.result}>
                  <Icon name={look.icon} size={16} tint={color.text.muted} />
                  <Text variant="bodyStrong" style={styles.value}>{responseText(effective, tenant.unit_system)}</Text>
                </View>
                {onCorrect && correctableSeq === step.card.seq ? <Button label={commonText.correct} variant="quiet" icon="pencil-outline" onPress={onCorrect} testID="correct-last" /> : null}
              </View>}
              {previous ? (
                <Text variant="footnote" tone="secondary">
                  {visitText.previous(responseText(previous, tenant.unit_system))}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
      {answered.length > 2 ? (
        <PressableScale onPress={() => setOpen((o) => !o)} accessibilityRole="button" style={styles.more}>
          <Text variant="subhead" tone="action" style={styles.bold}>
            {open ? commonText.showFewer : visitText.showSteps(answered.length)}
          </Text>
          <Icon name={open ? 'chevron-up' : 'chevron-down'} size={20} tint={color.action.primary} />
        </PressableScale>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: space.sm, paddingTop: space.lg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.border.subtle },
  row: { flexDirection: 'row', gap: space.md, alignItems: 'flex-start', paddingVertical: space.xs },
  number: { width: 28, height: 28, borderRadius: 14, backgroundColor: color.bg.sunken, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  bold: { fontWeight: '700' },
  text: { flex: 1, minWidth: 0, gap: 2 },
  answer: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: space.xs },
  result: { flexDirection: 'row', alignItems: 'center', flexGrow: 1, maxWidth: '100%', gap: space.xs },
  value: { flexShrink: 1, minWidth: 0 },
  more: { flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: touch.min },
});
