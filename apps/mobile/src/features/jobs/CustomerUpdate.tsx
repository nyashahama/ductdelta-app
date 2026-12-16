import * as Clipboard from 'expo-clipboard';

import { Button, SectionHeader, Text, useToast } from '@/ui';

export function CustomerUpdate({ text }: { text: string }) {
  const toast = useToast();
  async function copy() {
    const copied = await Clipboard.setStringAsync(text, { android: { isSensitive: true } }).catch(() => false);
    if (copied) toast('Customer update copied');
    else toast('Select the text to copy it.', 'warning');
  }

  return (
    <>
      <SectionHeader title="Customer update" />
      <Text variant="callout" selectable>{text}</Text>
      <Text variant="footnote" tone="secondary">Review before sharing. Copying sends nothing.</Text>
      <Button label="Copy customer update" iconRight="content-copy" variant="secondary" onPress={copy} />
    </>
  );
}
