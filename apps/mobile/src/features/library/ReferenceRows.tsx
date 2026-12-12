import { router } from 'expo-router';
import { Keyboard, StyleSheet, View } from 'react-native';

import type { FaultCode } from '@/api/schemas';
import { color, Icon, type IconName, PressableScale, space, Text } from '@/ui';

export function openPage(id: string) {
  Keyboard.dismiss();
  router.push({ pathname: '/page/[id]', params: { id } });
}

export function ReferenceRow({ id, label, number, icon, detail, source, accessibilityLabel }: { id: string; label: string; number: number; icon: IconName; detail?: string; source?: string; accessibilityLabel?: string }) {
  return (
    <PressableScale
      depth={0.985}
      onPress={() => openPage(id)}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? `${label}, page ${number}`}
      style={styles.reference}
    >
      <View style={styles.thumbnail}>
        <Icon name={icon} size={21} tint={color.action.primary} />
      </View>
      <View style={styles.flex}>
        <Text variant="bodyStrong">{label}</Text>
        {source ? <Text variant="footnote" tone="secondary">{source}</Text> : null}
        {detail ? <Text variant="subhead" tone="secondary" numberOfLines={3}>{detail}</Text> : null}
      </View>
      <Text variant="footnote" tone="secondary" style={styles.mono}>{`p. ${number}`}</Text>
      <Icon name="arrow-top-right" size={17} tint={color.text.secondary} />
    </PressableScale>
  );
}

export function FaultCodeRow({ code }: { code: FaultCode }) {
  return (
    <ReferenceRow
      id={code.page_id}
      label={`${code.code} · ${code.meaning}`}
      accessibilityLabel={`Fault code ${code.code}: ${code.meaning}`}
      number={code.page_number}
      source={code.document_title}
      detail={code.probable_causes.length ? `Likely: ${code.probable_causes.join(', ')}` : undefined}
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
