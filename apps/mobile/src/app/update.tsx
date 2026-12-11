import { Linking, StyleSheet, View } from 'react-native';

import { describeError } from '@/api/errors';
import { updateUrl } from '@/config';
import { DetailIntro } from '@/features/me/ProfileDetails';
import { useSyncState } from '@/offline/DataProvider';
import { useOutboxRows } from '@/offline/useOutbox';
import { Banner, Button, Screen, space, Text, useToast } from '@/ui';
import { Wordmark } from '@/ui/Wordmark';

/** Shown when the server answers 426. */
export default function UpdateRequired() {
  const sync = useSyncState();
  const { rows } = useOutboxRows();
  const toast = useToast();
  const unsent = sync.pending + sync.needsAttention;
  const latest = rows.at(-1);
  const url = updateUrl;
  return (
    <Screen
      contentStyle={styles.content}
      footer={url ? <Button label="Get the update" size="large" block onPress={() => void Linking.openURL(url).catch((error: unknown) => toast(describeError(error)))} /> : undefined}
    >
      <View style={styles.brand}><Wordmark /></View>
      <DetailIntro
        icon="cellphone"
        title={url ? 'Update DuctDelta' : 'Update required'}
        message="Install the latest version before continuing. Your unsent work will stay on this phone."
      />
      {unsent > 0 && latest ? (
        <Banner tone="verified" icon="check-all">
          {`Last local save   ·   ${new Date(latest.created_at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`}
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
