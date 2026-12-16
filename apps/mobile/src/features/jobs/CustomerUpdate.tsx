import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';

import { Button, SectionHeader, Text } from '@/ui';

export function CustomerUpdate({ text }: { text: string }) {
  const [receipt, setReceipt] = useState<{ text: string; copied: boolean }>();
  const [busy, setBusy] = useState(false);
  async function copy() {
    setBusy(true);
    const copied = await Clipboard.setStringAsync(text, { android: { isSensitive: true } }).catch(() => false);
    setReceipt({ text, copied });
    setBusy(false);
  }

  return (
    <>
      <SectionHeader title="Customer update" />
      <Text variant="callout" selectable>{text}</Text>
      <Text variant="footnote" tone="secondary">Review before sharing. Copying sends nothing.</Text>
      <Button label="Copy customer update" iconRight="content-copy" variant="secondary" loading={busy} onPress={copy} />
      {receipt?.text === text && <Text variant="smallStrong" tone={receipt.copied ? 'verified' : 'unverified'} accessibilityLiveRegion="polite">
        {receipt.copied ? 'Customer update copied' : 'Select the text to copy it.'}
      </Text>}
    </>
  );
}
