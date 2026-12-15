import type { ReactNode } from 'react';
import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import type { Citation, StoredStepCard } from '@/api/schemas';
import { commonText, visitText } from '@/messages';
import { Banner, color, Icon, PressableScale, radius, space, Text, touch, type IconName } from '@/ui';

export const stepKindLook: Record<StoredStepCard['kind'], { label: string; icon: IconName }> = {
  test: { label: visitText.measure, icon: 'gauge' },
  inspect: { label: visitText.inspect, icon: 'eye-outline' },
  ask: { label: visitText.question, icon: 'comment-question-outline' },
  conclude: { label: visitText.conclusion, icon: 'flag-checkered' },
};

function citationLabel(citation: Citation): string {
  return citation.label ?? (citation.source === 'page' ? commonText.manualPage : commonText.pastFix);
}

export function openCitation(citation: Citation) {
  if (citation.source === 'page') {
    router.push({ pathname: '/page/[id]', params: { id: citation.id } });
  } else {
    router.push({ pathname: '/fix/[id]', params: { id: citation.id } });
  }
}

/** A citation opens the actual page or fix, including when viewed from a draft. */
export function Citations({ card, compact = false, testIDPrefix }: { card: StoredStepCard; compact?: boolean; testIDPrefix?: string }) {
  if (card.citations.length === 0) {
    return compact ? null : (
      <View style={styles.sourceRow}>
        <Icon name="book-off-outline" size={18} tint={color.unverified.text} />
        <Text variant="footnote" tone="unverified" style={styles.flex}>{visitText.noSource}</Text>
      </View>
    );
  }
  return (
    <View>
      {card.citations.map((citation, index) => {
        if (!citation.verified) {
          return (
            <View key={`${citation.id}-${index}`} style={styles.sourceRow}>
              <Icon name="alert-circle-outline" size={20} tint={color.unverified.text} />
              <View style={styles.sourceText}>
                <Text variant="subhead" tone="unverified">{visitText.unconfirmed}</Text>
                {!compact && citation.claim ? <Text variant="callout" tone="secondary">{citation.claim}</Text> : null}
              </View>
            </View>
          );
        }
        const label = citationLabel(citation);
        return (
          <PressableScale
            key={`${citation.id}-${index}`}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint={citation.claim}
            onPress={() => openCitation(citation)}
            style={styles.sourceRow}
            testID={testIDPrefix ? `${testIDPrefix}-${index}` : undefined}
          >
            <Icon name={citation.source === 'page' ? 'book-open-page-variant-outline' : 'clipboard-text-outline'} size={20} tint={color.action.primary} />
            <View style={styles.sourceText}>
              <Text variant="subhead" tone="action">{label}</Text>
              {!compact && citation.claim ? <Text variant="callout" tone="secondary">{citation.claim}</Text> : null}
            </View>
            <Icon name="arrow-top-right" size={17} tint={color.action.primary} />
          </PressableScale>
        );
      })}
    </View>
  );
}

/** Lockout and PPE lines. They lead every card that has them (design/17-mobile.md §6). */
export function SafetyNote({ card }: { card: Pick<StoredStepCard, 'safety' | 'safety_added_by_server'> }) {
  if (card.safety.length === 0) {
    return null;
  }
  return (
    <View style={styles.safety} accessibilityRole="alert" testID="safety">
      <View style={styles.safetyHeading}>
        <Icon name="shield-alert-outline" size={22} tint={color.safety.text} />
        <Text variant="headline" tone="safety">{visitText.safety}</Text>
      </View>
      <View style={styles.safetyList}>
        {card.safety.map((line) => {
          // "Electrical hazard: use LOTO…": the hazard is what the eye looks for.
          const split = /^([^:]{3,40}):\s+([\s\S]+)$/.exec(line);
          return (
            <View key={line} style={styles.safetyRow}>
              <Text variant="bodyStrong" tone="safety">
                •
              </Text>
              <Text variant="body" tone="safety" style={styles.flex}>
                {split ? (
                  <>
                    <Text variant="bodyStrong" tone="safety">{`${split[1]}: `}</Text>
                    {split[2]}
                  </>
                ) : (
                  line
                )}
              </Text>
            </View>
          );
        })}
        {card.safety_added_by_server ? (
          <Text variant="footnote" tone="safety">
            {visitText.safetySource}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export function CardNotices({ card, includeSafety = true }: { card: StoredStepCard; includeSafety?: boolean }) {
  return (
    <>
      {includeSafety ? <SafetyNote card={card} /> : null}
      {card.unverified_claims ? (
        <Banner tone="unverified" title={visitText.checkFirst}>{visitText.unverified}</Banner>
      ) : null}
      {card.escalation ? (
        <Banner tone="info" icon="account-hard-hat-outline" title={visitText.escalate}>{visitText.mayNeedHelp}</Banner>
      ) : null}
    </>
  );
}

function ExampleDisplay() {
  return (
    <View style={styles.displayExample}>
      <View style={styles.controller}>
        <View style={styles.display}>
          <Text style={styles.displayCaption}>{visitText.controllerExample}</Text>
          <View style={styles.displayAlert}><Icon name="alert-outline" size={17} tint="#91F5D0" /><Text style={styles.displayMessage}>{visitText.filterExample}</Text></View>
        </View>
        <View style={styles.keys}>
          {Array.from({ length: 5 }, (_, index) => <View key={index} style={styles.key} />)}
        </View>
      </View>
      <Text variant="footnote" tone="secondary">{visitText.exampleDisplay}</Text>
    </View>
  );
}

export function StepCardView({ card, expected }: { card: StoredStepCard; expected?: ReactNode }) {
  const look = stepKindLook[card.kind];
  return (
    <View key={card.seq} style={styles.card} testID="step-card">
      <CardNotices card={card} />

      <Text variant="kicker" tone="action" accessibilityRole="header" style={styles.kicker}>
        {visitText.stepLabel(card.step_number, look.label)}
      </Text>
      <Text variant="title1" testID="step-title" style={styles.title}>{card.title}</Text>
      <Text variant="body" tone="secondary">{card.instruction}</Text>
      {expected}
      {card.kind === 'inspect' && /alert|display|controller/i.test(card.title) && /filter/i.test(card.title) ? <ExampleDisplay /> : null}
      <Citations card={card} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: 10 },
  safety: { backgroundColor: color.safety.bg, borderLeftWidth: 4, borderLeftColor: color.safety.border, borderRadius: radius.sm, padding: space.md, gap: space.sm },
  safetyHeading: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  safetyList: { gap: space.sm },
  safetyRow: { flexDirection: 'row', gap: space.sm },
  flex: { flex: 1 },
  kicker: { fontFamily: 'GeistMono-500', fontSize: 12, letterSpacing: 0.55 },
  title: { fontSize: 30, lineHeight: 35, letterSpacing: -1.25 },
  displayExample: { alignItems: 'center', backgroundColor: '#F0F3FE', paddingVertical: 18, paddingHorizontal: 16, borderRadius: 22, gap: 9 },
  controller: { width: '80%', maxWidth: 250, backgroundColor: color.bg.canvas, borderRadius: 16, padding: 12, gap: 9 },
  display: { backgroundColor: color.offline.bg, borderRadius: 8, padding: 10, gap: 6 },
  displayAlert: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  displayCaption: { color: '#C6D0E2', fontFamily: 'GeistMono-500', fontSize: 12, lineHeight: 16 },
  displayMessage: { color: '#91F5D0', fontFamily: 'GeistMono-500', fontSize: 14, lineHeight: 18, flexShrink: 1 },
  keys: { flexDirection: 'row', gap: 7 },
  key: { flex: 1, height: 13, borderRadius: 4, backgroundColor: color.bg.sunken },
  sourceRow: { flexDirection: 'row', gap: space.md, alignItems: 'center', minHeight: touch.min, paddingVertical: space.xs, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border.subtle },
  sourceText: { flex: 1, gap: space.xs },
});
