import { Linking, StyleSheet, View } from 'react-native';

import { describeError } from '@/api/errors';
import { updateUrl } from '@/config';
import { DetailIntro } from '@/features/me/ProfileDetails';
import { syncText, updateText } from '@/messages';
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
      scrollLabel={updateText.instructions}
      contentStyle={styles.content}
      footer={url ? <Button label={updateText.getUpdate} size="large" block onPress={() => void Linking.openURL(url).catch((error: unknown) => toast(describeError(error), 'warning'))} /> : undefined}
    >
      <View style={styles.brand}><Wordmark /></View>
      <DetailIntro
        icon="cellphone"
        title={url ? updateText.title : updateText.required}
        message={updateText.keepInstalled}
      />
      {failed ? (
        <Banner tone="unverified">{updateText.checkFailed}</Banner>
      ) : loaded && latest ? (
        <Banner tone="info" icon="cloud-upload-outline" title={syncText.unsentCount(rows.length)}>
          {updateText.lastSaved(dateTime(latest.created_at))}
        </Banner>
      ) : null}
      {!url ? <Text tone="secondary">{updateText.contactAdmin}</Text> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: space.xxl },
  brand: { minHeight: space.huge, alignItems: 'flex-start' },
});
