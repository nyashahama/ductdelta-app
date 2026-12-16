import { router } from 'expo-router';
import { memo } from 'react';
import { Keyboard, StyleSheet, useWindowDimensions, View } from 'react-native';

import type { FaultCode, Part } from '@/api/schemas';
import { libraryText } from '@/messages';
import { color, Icon, type IconName, PressableScale, space, Text } from '@/ui';

export function useCompactReferences() {
  const { width, fontScale } = useWindowDimensions();
  return width / fontScale < 310;
}

export function openPage(id: string) {
  Keyboard.dismiss();
  router.push({ pathname: '/page/[id]', params: { id } });
}

export const ReferenceRow = memo(function ReferenceRow({ id, label, number, icon, detail, source, accessibilityLabel, compact }: {
  id: string; label: string; number: number; icon: IconName;
  detail?: string; source?: string; accessibilityLabel?: string; compact: boolean;
}) {
  const page = <Text variant="footnote" tone="secondary" style={styles.mono}>{libraryText.shortPage(number)}</Text>;
  return (
    <PressableScale
      depth={0.985}
      onPress={() => openPage(id)}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? libraryText.pageLabel(label, number)}
      style={styles.reference}
    >
      {!compact && <View style={styles.thumbnail}>
        <Icon name={icon} size={21} tint={color.action.primary} />
      </View>}
      <View style={styles.flex}>
        <Text variant="bodyStrong">{label}</Text>
        {compact ? page : null}
        {source ? <Text variant="footnote" tone="secondary">{source}</Text> : null}
        {detail ? <Text variant="subhead" tone="secondary" numberOfLines={3}>{detail}</Text> : null}
      </View>
      {compact ? null : page}
      <Icon name="arrow-top-right" size={17} tint={color.text.secondary} />
    </PressableScale>
  );
});

function sourceLabel(title: string, item: Part | FaultCode, detail?: string) {
  return [title, item.document_title, libraryText.pageReference(item.page_number), detail].filter(Boolean).join(', ');
}

export function PartRow({ part, compact }: { part: Part; compact: boolean }) {
  return (
    <ReferenceRow compact={compact} id={part.page_id} label={part.part_number} number={part.page_number}
      accessibilityLabel={sourceLabel(part.part_number, part, part.description)}
      source={part.document_title} detail={part.description} icon="layers-outline" />
  );
}

export function FaultCodeRow({ code, compact, brief = false }: { code: FaultCode; compact: boolean; brief?: boolean }) {
  const detail = !brief && code.probable_causes.length ? libraryText.likelyCauses(code.probable_causes) : undefined;
  return (
    <ReferenceRow
      compact={compact}
      id={code.page_id}
      label={`${code.code} · ${code.meaning}`}
      accessibilityLabel={sourceLabel(libraryText.faultLabel(code.code, code.meaning), code, detail)}
      number={code.page_number}
      source={code.document_title}
      detail={detail}
      icon="alert-outline"
    />
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  mono: { fontFamily: 'GeistMono-500', fontWeight: 'normal', letterSpacing: 0.45 },
  reference: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 66, paddingVertical: space.sm, borderBottomColor: color.border.subtle, borderBottomWidth: StyleSheet.hairlineWidth },
  thumbnail: { width: 43, height: 43, borderRadius: 13, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
});
