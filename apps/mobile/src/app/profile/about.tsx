import { router } from 'expo-router';
import { View } from 'react-native';

import { useSignedIn } from '@/auth/session';
import { appVersion } from '@/config';
import { useSavedPageCount } from '@/features/library/savedPages';
import { backToProfile, DetailLine, roleLabels } from '@/features/me/ProfileDetails';
import { Button, ListRow, Screen, space, Text } from '@/ui';
import { TopBar } from '@/ui/TopBar';
import { Wordmark } from '@/ui/Wordmark';

export default function AppDetails() {
  const { user, tenant } = useSignedIn();
  const pages = useSavedPageCount();
  return (
    <>
      <TopBar title="App details" onBack={backToProfile} />
      <Screen topInset={false} contentStyle={{ paddingHorizontal: space.xxl }} footer={<Button label="Back to profile" size="large" block onPress={backToProfile} />}>
        <Wordmark />
        <Text variant="display" accessibilityRole="header">Field app</Text>
        <View>
          <DetailLine label="Version" value={appVersion} />
          <DetailLine label="Company" value={tenant.name} />
          <DetailLine label="Role" value={roleLabels[user.role]} />
          <DetailLine label="Account" value={user.email} />
          {pages.data !== undefined ? <DetailLine label="Saved manual pages" value={String(pages.data)} /> : null}
        </View>
        <ListRow icon="cellphone" title="Manage devices" onPress={() => router.push('/profile/devices')} />
      </Screen>
    </>
  );
}
