import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';

import { syncText } from '@/messages';
import { refreshNetwork } from '@/offline/network';
import { Button, useToast } from '@/ui';

/** The normal reconnect listeners resume the visit and send any waiting changes. */
export function CheckConnection() {
  const [checking, setChecking] = useState(false);
  const focused = useRef(false);
  const toast = useToast();
  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => { focused.current = false; };
  }, []));

  async function check() {
    setChecking(true);
    const online = await refreshNetwork();
    setChecking(false);
    if (!focused.current || online) return;
    if (online === null) toast(syncText.connectionFailed, 'warning');
    else toast(syncText.stillOffline, 'info');
  }

  return <Button label={syncText.checkConnection} size="large" block iconRight="refresh" loading={checking} onPress={check} />;
}
