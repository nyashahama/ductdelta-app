import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Linking } from 'react-native';

import { getManualContact } from '@/api/endpoints';
import { useApi, useSignedIn } from '@/auth/session';
import { apiBaseUrl } from '@/config';
import { jobText, libraryText } from '@/messages';
import { useOnline } from '@/offline/network';
import { Banner, Button, Text } from '@/ui';

export function ManualHelp({ warning, disabled }: { warning?: boolean; disabled?: boolean }) {
  const { user } = useSignedIn();
  const [failed, setFailed] = useState(false);
  const canUpload = user.role === 'lead' || user.role === 'admin';
  const api = useApi();
  const online = useOnline();
  const contact = useQuery({
    queryKey: ['manual-contact', user.id],
    queryFn: ({ signal }) => getManualContact(api, signal),
    enabled: online && !canUpload,
    retry: false,
    staleTime: 60_000,
  });
  const owner = online && contact.isSuccess && 'name' in contact.data ? contact.data.name : undefined;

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
            : libraryText.missingManualTech(owner)}
        </Banner>
      )}
      {canUpload ? (
        <Button label={libraryText.upload} variant="secondary" icon="open-in-new" disabled={disabled} block onPress={openUpload} />
      ) : !warning && (
        <Text variant="callout" align="center" tone="secondary">{libraryText.askLead(owner)}</Text>
      )}
      {canUpload && failed && (
        <Banner tone="danger">{libraryText.webFailed}</Banner>
      )}
    </>
  );
}
