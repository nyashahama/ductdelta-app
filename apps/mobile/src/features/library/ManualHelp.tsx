import { useState } from 'react';
import { Linking } from 'react-native';

import { useSignedIn } from '@/auth/session';
import { apiBaseUrl } from '@/config';
import { Banner, Button, Text } from '@/ui';

export function ManualHelp({ warning, disabled }: { warning?: boolean; disabled?: boolean }) {
  const { user } = useSignedIn();
  const [failed, setFailed] = useState(false);
  const canUpload = user.role === 'lead' || user.role === 'admin';

  async function openUpload() {
    // The browser signs in separately. Never pass a token, query or job details.
    setFailed(false);
    try {
      await Linking.openURL(apiBaseUrl + '/admin/documents/new');
    } catch {
      setFailed(true);
    }
  }

  return (
    <>
      {warning && (
        <Banner tone="unverified" title="No matching manual">
          {canUpload ? 'Suggested checks are unverified. Confirm them against the manufacturer’s instructions.'
            : 'Suggested checks are unverified. Ask your lead to add the manual.'}
        </Banner>
      )}
      {canUpload ? (
        <Button label="Upload manual on web" variant="secondary" icon="open-in-new" disabled={disabled} block onPress={openUpload} />
      ) : !warning && (
        <Text variant="callout" align="center" tone="secondary">Ask your lead to add a missing manual.</Text>
      )}
      {canUpload && failed && (
        <Banner tone="danger">Couldn’t open the browser. Open Manuals in the DuctDelta web app to add a PDF.</Banner>
      )}
    </>
  );
}
