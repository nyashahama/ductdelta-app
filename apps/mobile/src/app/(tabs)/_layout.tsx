import { NativeTabs } from 'expo-router/native-tabs';
import { Platform } from 'react-native';

import { useSyncState } from '@/offline/DataProvider';
import { color, palette } from '@/ui';

/** The web build draws a floating pill; give it the app's ink instead of the default grey. */
const web = Platform.OS === 'web' ? { backgroundColor: palette.ink, labelStyle: { color: palette.green200 } } : {};

/** Platform tab bar: Liquid Glass on iOS, Material 3 on Android. */
export default function TabsLayout() {
  const { needsAttention } = useSyncState();
  return (
    <NativeTabs
      tintColor={color.action.primary}
      iconColor={color.text.secondary}
      indicatorColor={color.action.secondaryBg}
      badgeBackgroundColor={color.danger.solid}
      labelVisibilityMode="labeled"
      {...web}
    >
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Label>Jobs</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'wrench.and.screwdriver', selected: 'wrench.and.screwdriver.fill' }} md="home_repair_service" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="library">
        <NativeTabs.Trigger.Label>Library</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'book', selected: 'book.fill' }} md="menu_book" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="me">
        <NativeTabs.Trigger.Label>Me</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'person.crop.circle', selected: 'person.crop.circle.fill' }} md="account_circle" />
        {/* A badge with any text shows, even "0" with hidden set, so leave it out instead. */}
        {needsAttention > 0 ? <NativeTabs.Trigger.Badge>{String(needsAttention)}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
