import { Linking, StyleSheet, View } from 'react-native';

import { describeError } from '@/api/errors';
import { updateUrl } from '@/config';
import { DetailIntro } from '@/features/me/ProfileDetails';
import { useOutboxRows } from '@/offline/useOutbox';
import { Banner, Button, Screen, space, Text, useToast } from '@/ui';
import { Wordmark } from '@/ui/Wordmark';
import { useWorkTime } from '@/ui/useWorkTime';

/** Shown when the server answers 426. */
export default function UpdateRequired() {
  const { dateTime } = useWorkTime();
  const { rows, failed, loaded } = useOutboxRows();
  const toast = useToast();
  const latest = rows.at(-1);
  const url = updateUrl;
  return (
    <Screen
      scrollLabel="Update instructions"
      contentStyle={styles.content}
      footer={url ? <Button label="Get the update" size="large" block onPress={() => void Linking.openURL(url).catch((error: unknown) => toast(describeError(error), 'warning'))} /> : undefined}
    >
      <View style={styles.brand}><Wordmark /></View>
      <DetailIntro
        icon="cellphone"
        title={url ? 'Update DuctDelta' : 'Update required'}
        message="Update DuctDelta to continue. Do not uninstall the app or clear its data. This would delete your unsent work."
      />
      {failed ? (
        <Banner tone="unverified">Couldn’t check for unsent changes. Keep the app installed.</Banner>
      ) : loaded && latest ? (
        <Banner tone="info" icon="cloud-upload-outline" title={`${rows.length} unsent ${rows.length === 1 ? 'change' : 'changes'}`}>
          {`Last saved on this phone · ${dateTime(latest.created_at)}`}
        </Banner>
      ) : null}
      {!url ? <Text tone="secondary">Get the update from your app store or contact your administrator.</Text> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: space.xxl },
  brand: { minHeight: 80, alignItems: 'flex-start', marginBottom: space.lg },
});
