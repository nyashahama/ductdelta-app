import { router } from 'expo-router';
import { View } from 'react-native';

import { useSignedIn } from '@/auth/session';
import { appVersion } from '@/config';
import { useSavedPageCount } from '@/features/library/savedPages';
import { backToProfile, DetailLine, roleLabels } from '@/features/me/ProfileDetails';
import { deviceText, profileText } from '@/messages';
import { Button, ListRow, Screen, space, Text } from '@/ui';
import { TopBar } from '@/ui/TopBar';
import { Wordmark } from '@/ui/Wordmark';

export default function AppDetails() {
  const { user, tenant } = useSignedIn();
  const pages = useSavedPageCount();
  return (
    <>
      <TopBar title={profileText.details} onBack={backToProfile} />
      <Screen topInset={false} contentStyle={{ paddingHorizontal: space.xxl }} footer={<Button label={profileText.back} size="large" block onPress={backToProfile} />}>
        <Wordmark />
        <Text variant="display" accessibilityRole="header">{profileText.fieldApp}</Text>
        <View>
          <DetailLine label={profileText.version} value={appVersion} />
          <DetailLine label={profileText.company} value={tenant.name} />
          <DetailLine label={profileText.role} value={roleLabels[user.role]} />
          <DetailLine label={profileText.account} value={user.email} />
          {pages.data !== undefined ? <DetailLine label={profileText.manualPages} value={String(pages.data)} /> : null}
        </View>
        <ListRow icon="cellphone" title={deviceText.manage} onPress={() => router.push('/profile/devices')} />
      </Screen>
    </>
  );
}
