import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import type { User } from '@/api/schemas';
import { useData } from '@/offline/DataProvider';
import { color, Divider, Icon, type IconName, space, Text } from '@/ui';

export const roleLabels: Record<User['role'], string> = { tech: 'Field technician', lead: 'Lead', admin: 'Admin' };

export function backToProfile() {
  if (router.canGoBack()) router.back();
  else router.replace('/me');
}

export function openSavedPages() {
  router.navigate({ pathname: '/library', params: { saved: '1' } });
}

export function useSavedPageCount() {
  const { cache } = useData();
  return useQuery({ queryKey: ['library-saved', 'count'], queryFn: () => cache.pageCount() });
}

export function DetailIntro({ icon, title, message, tone = 'brand' }: { icon?: IconName; title: string; message: string; tone?: 'brand' | 'danger' | 'verified' }) {
  const { width, height, fontScale } = useWindowDimensions();
  const compact = height < 650 || width / fontScale < 290;
  const look = {
    brand: { bg: color.action.secondaryBg, fg: color.action.primary },
    danger: { bg: color.danger.bg, fg: color.danger.text },
    verified: { bg: color.verified.bg, fg: color.verified.text },
  }[tone];
  return (
    <View style={[styles.intro, compact && { gap: space.sm, paddingTop: 0 }]}>
      {icon && !compact && (
        <View style={[styles.icon, { backgroundColor: look.bg }]}>
          <Icon name={icon} size={32} tint={look.fg} />
        </View>
      )}
      <Text variant={compact ? 'title2' : 'display'} accessibilityRole="header">{title}</Text>
      <Text tone="secondary">{message}</Text>
    </View>
  );
}

export function DetailLine({ label, value }: { label: string; value: string }) {
  return (
    <>
      <View style={styles.detailLine}>
        <Text variant="subhead" tone="secondary" style={styles.label}>{label}</Text>
        <Text variant="subhead" style={styles.value}>{value}</Text>
      </View>
      <Divider />
    </>
  );
}

const styles = StyleSheet.create({
  intro: { gap: space.lg, paddingTop: space.md, paddingBottom: space.sm },
  icon: { width: 74, height: 74, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  detailLine: { flexDirection: 'row', gap: space.md, alignItems: 'center', minHeight: 54, paddingVertical: space.sm },
  label: { flex: 1 },
  value: { flexShrink: 1, textAlign: 'right' },
});
