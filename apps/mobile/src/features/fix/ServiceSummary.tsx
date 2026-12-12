import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useState } from 'react';
import { Modal, StyleSheet, View } from 'react-native';

import { Button, color, Divider, haptics, Icon, Screen, Text } from '@/ui';
import { TopBar } from '@/ui/TopBar';

type Handoff = { text: string; copied: boolean };

export function useServiceSummary() {
  const [result, setResult] = useState<Handoff | null>(null);
  async function copy(text: string) {
    const copied = await Clipboard.setStringAsync(text, { android: { isSensitive: true } }).catch(() => false);
    if (copied) haptics.success();
    setResult({ text, copied });
  }
  return { copy, result, dismiss: () => setResult(null) };
}

export function ServiceSummary({ result, dismiss, site, unit }: {
  result: Handoff | null;
  dismiss: () => void;
  site?: string | null;
  unit?: string | null;
}) {
  if (!result) return null;
  const { text, copied } = result;
  return (
    <Modal visible animationType="slide" onRequestClose={dismiss}>
      <TopBar title="Service summary" onBack={dismiss} />
      <Screen topInset={false} scrollLabel="Service summary" footer={
        <>
          <Button label="Back to jobs" size="large" block testID="summary-jobs" onPress={() => {
            dismiss();
            if (router.canDismiss()) router.dismissAll();
            else router.replace('/');
          }} />
          <Button label="View repair" variant="quiet" block onPress={dismiss} />
        </>
      }>
        <View style={[styles.icon, { backgroundColor: copied ? color.verified.bg : color.unverified.bg }]}>
          <Icon name={copied ? 'check-all' : 'content-copy'} tint={copied ? color.verified.text : color.unverified.text} size={29} />
        </View>
        <Text variant="display" accessibilityRole="header">{copied ? 'Summary copied' : 'Copy manually'}</Text>
        <Text tone="secondary">{copied ? 'Paste this into the service system.' : 'Clipboard access failed. Select the summary below and choose Copy.'}</Text>
        <View style={styles.card}>
          <Text variant="title3">{site || unit || 'Service report'}</Text>
          {site && unit ? <Text variant="subhead" tone="secondary">{unit}</Text> : null}
          <Divider />
          <Text selectable testID="copied-summary">{text}</Text>
        </View>
      </Screen>
    </Modal>
  );
}

const styles = StyleSheet.create({
  icon: { width: 62, height: 62, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  card: { padding: 18, borderRadius: 20, gap: 14, backgroundColor: color.bg.surface },
});
