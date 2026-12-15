import { useState } from 'react';
import { Linking } from 'react-native';

import { useSignedIn } from '@/auth/session';
import { apiBaseUrl } from '@/config';
import { jobText, libraryText } from '@/messages';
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
        <Banner tone="unverified" title={jobText.noMatchingManual}>
          {canUpload ? libraryText.missingManualAdmin
            : libraryText.missingManualTech}
        </Banner>
      )}
      {canUpload ? (
        <Button label={libraryText.upload} variant="secondary" icon="open-in-new" disabled={disabled} block onPress={openUpload} />
      ) : !warning && (
        <Text variant="callout" align="center" tone="secondary">{libraryText.askLead}</Text>
      )}
      {canUpload && failed && (
        <Banner tone="danger">{libraryText.webFailed}</Banner>
      )}
    </>
  );
}
