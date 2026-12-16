import * as Clipboard from 'expo-clipboard';
import { useEffect, useRef, useState } from 'react';

import { Button, SectionHeader, Text } from '@/ui';

type Props = {
  text: string;
  verify: (signal: AbortSignal) => Promise<boolean>;
  guard?: { checking: boolean; notice: string; runCopy: (action: () => Promise<void>) => Promise<void> };
};

export function CustomerUpdate({ text, verify, guard }: Props) {
  const [receipt, setReceipt] = useState<{ text: string; copied: boolean }>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const feedback = receipt?.text === text && !guard?.checking && !guard?.notice ? receipt : undefined;
  useEffect(() => () => pending.current?.abort(), [text]);
  async function copy() {
    if (pending.current) return;
    const check = new AbortController();
    pending.current = check;
    setReceipt(undefined);
    setBusy(true);
    try {
      if (!await verify(check.signal) || check.signal.aborted) return;
      const copied = await Clipboard.setStringAsync(text, { android: { isSensitive: true } }).catch(() => false);
      if (!check.signal.aborted) setReceipt({ text, copied });
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }

  return (
    <>
      <SectionHeader title="Customer update" />
      <Text variant="callout" selectable={!!feedback && !feedback.copied}>{text}</Text>
      <Text variant="footnote" tone="secondary">Review before sharing. Copying sends nothing.</Text>
      <Button label="Copy customer update" iconRight="content-copy" variant="secondary" loading={busy}
        disabled={guard?.checking} onPress={guard ? () => guard.runCopy(copy) : copy} />
      {feedback && <Text variant="smallStrong" tone={feedback.copied ? 'verified' : 'unverified'} accessibilityLiveRegion="polite">
        {feedback.copied ? 'Customer update copied' : 'Select the text to copy it.'}
      </Text>}
    </>
  );
}
