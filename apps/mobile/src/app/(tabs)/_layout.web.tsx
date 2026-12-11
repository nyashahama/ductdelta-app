import { Tabs } from 'expo-router';

import { useSyncState } from '@/offline/DataProvider';
import { color, Icon, space, type, type IconName } from '@/ui';

const destinations: { name: string; title: string; icon: IconName }[] = [
  { name: 'index', title: 'Jobs', icon: 'briefcase-outline' },
  { name: 'library', title: 'Library', icon: 'book-open-page-variant-outline' },
  { name: 'me', title: 'Me', icon: 'account-circle-outline' },
];

/** The web verification build keeps destinations at the same edge as a phone. */
export default function WebTabs() {
  const { needsAttention } = useSyncState();
  return (
    <Tabs screenOptions={{
      headerShown: false,
      tabBarLabelPosition: 'below-icon',
      tabBarActiveTintColor: color.action.primary,
      tabBarActiveBackgroundColor: color.info.bg,
      tabBarInactiveTintColor: color.text.muted,
      tabBarLabelStyle: type.footnote,
      tabBarStyle: { height: 64, paddingVertical: space.xs, borderTopColor: color.border.subtle, backgroundColor: color.bg.canvas },
      tabBarBadgeStyle: { backgroundColor: color.danger.solid, color: color.text.inverse },
    }}>
      {destinations.map(({ name, title, icon }) => (
        <Tabs.Screen key={name} name={name} options={{
          title, tabBarAccessibilityLabel: title,
          tabBarBadge: name === 'me' && needsAttention > 0 ? needsAttention : undefined,
          tabBarIcon: ({ focused }) => <Icon name={icon} tint={focused ? color.action.primary : color.text.muted} />,
        }} />
      ))}
    </Tabs>
  );
}
