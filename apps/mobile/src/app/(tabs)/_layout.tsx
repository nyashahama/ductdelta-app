import { router, Tabs } from 'expo-router';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { issuePreview } from '@/features/jobs/day';
import { useWorkday, WorkdayProvider } from '@/features/jobs/Workday';
import { commonText, navigationText, syncText } from '@/messages';
import { useSyncState } from '@/offline/DataProvider';
import { color, Icon, palette, PressableScale, Text } from '@/ui';
import { Photo } from '@/ui/Photo';
import { useKeyboardOpen } from '@/ui/useKeyboardOpen';

const destinations = [
  { name: 'index', path: '/', title: commonText.day, icon: 'layers' },
  { name: 'library', path: '/library', title: commonText.library, icon: 'book-open-outline' },
  { name: 'me', path: '/me', title: commonText.profile, icon: 'account-outline' },
] as const;

function VisitShortcut() {
  const { current, target, repair, resume, detail, review } = useWorkday();
  const { width, fontScale } = useWindowDimensions();
  const narrow = width / fontScale < 300;
  if (!target || !current) return null;
  const report = target.kind === 'report';
  const title = detail?.asset?.site_name || issuePreview(current.reported_fault) || commonText.visit;
  const action = report ? commonText.viewReport : repair ? commonText.resumeRepair : review ?? commonText.resumeDiagnosis;
  return (
    <PressableScale accessibilityRole="button" accessibilityLabel={navigationText.shortcut(action, title)}
      onPress={resume} style={styles.shortcut} testID="visit-shortcut">
      {!narrow && <Photo kind="unit" style={styles.unit} />}
      <View style={styles.copy}>
        <Text variant="smallStrong" tone="inverse" numberOfLines={2}>{title}</Text>
        <Text style={{ color: report ? palette.aqua : palette.blue200 }} variant="footnote" chrome>
          {action}
        </Text>
      </View>
      <Icon name={report ? 'file-check-outline' : repair ? 'file-document-outline' : 'arrow-top-right'} tint={palette.white} size={21} />
    </PressableScale>
  );
}

function Dock({ active }: { active: string }) {
  const { needsAttention, countsFailed } = useSyncState();
  const { bottom } = useSafeAreaInsets();
  const { setOverview } = useWorkday();
  // A custom tab bar has to relinquish its own space to the keyboard.
  const typing = useKeyboardOpen();
  if (typing) return null;
  return (
    <View style={[styles.dock, { paddingBottom: Math.max(12, bottom) }]}>
      {active !== 'index' && <VisitShortcut />}
      <View style={styles.actions}>
        <View accessibilityRole="tablist" style={styles.tabs}>
          {destinations.map(({ name, path, title, icon }) => {
            const selected = active === name;
            const tint = selected ? color.action.onSecondary : color.text.secondary;
            const badge = name === 'me' && !countsFailed && needsAttention > 0;
            return (
              <PressableScale key={name} accessibilityRole="tab" accessibilityLabel={title}
                accessibilityHint={badge ? syncText.attentionCount(needsAttention) : undefined}
                accessibilityState={{ selected }} style={styles.tab}
                onPress={() => {
                  if (name === 'index') setOverview(selected);
                  if (!selected) router.navigate(path);
                }}>
                <View style={[styles.pill, selected && styles.selected]}>
                  <Icon name={icon} size={22} tint={tint} />
                  {badge && <View style={styles.badge} />}
                </View>
                <Text variant="footnote" chrome style={{ color: tint, fontFamily: 'Geist-600' }}>{title}</Text>
              </PressableScale>
            );
          })}
        </View>
        <PressableScale accessibilityRole="button" accessibilityLabel={commonText.newJob} testID="new-job"
          onPress={() => router.push('/job/new')} style={styles.add}>
          <Icon name="plus" size={22} tint={palette.white} />
        </PressableScale>
      </View>
    </View>
  );
}

export default function TabsLayout() {
  return (
    <WorkdayProvider>
      <Tabs screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: color.bg.canvas }, tabBarHideOnKeyboard: true }}
        tabBar={({ state }) => <Dock active={state.routes[state.index]!.name} />}>
        {destinations.map(({ name, title }) => <Tabs.Screen key={name} name={name} options={{ title }} />)}
      </Tabs>
    </WorkdayProvider>
  );
}

const styles = StyleSheet.create({
  dock: { width: '100%', maxWidth: 720, alignSelf: 'center', backgroundColor: color.bg.canvas, paddingHorizontal: 18 },
  actions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 78, borderTopWidth: 1, borderColor: color.bg.sunken },
  tabs: { flex: 1, flexDirection: 'row' },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 66, gap: 3 },
  selected: { backgroundColor: color.action.secondaryBg },
  pill: { alignItems: 'center', justifyContent: 'center', width: 56, height: 32, borderRadius: 16 },
  badge: { width: 10, height: 10, backgroundColor: color.danger.solid, borderRadius: 5, position: 'absolute', top: 2, right: 7 },
  add: { alignItems: 'center', justifyContent: 'center', width: 54, height: 54, backgroundColor: color.text.primary, borderRadius: 27 },
  shortcut: { backgroundColor: color.offline.bg, flexDirection: 'row', gap: 12, alignItems: 'center', marginVertical: 8, padding: 10, paddingRight: 18, borderRadius: 19, minHeight: 68 },
  unit: { width: 48, height: 48, borderRadius: 13 },
  copy: { flex: 1, gap: 2 },
});
