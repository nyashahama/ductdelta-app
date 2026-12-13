import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';

import { ApiError, describeError, NetworkError } from '@/api/errors';
import { listDevices, revokeDevice } from '@/api/endpoints';
import type { AuthSession } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { deviceRows, type DeviceRow } from '@/features/me/deviceName';
import { backToProfile, DetailIntro } from '@/features/me/ProfileDetails';
import { deviceText } from '@/messages';
import { useOnline } from '@/offline/network';
import { Banner, Button, Divider, haptics, ListRow, Loading, Screen, space, Tag, Text, useToast } from '@/ui';
import { TopBar } from '@/ui/TopBar';
import { useRetryDelay, waitLabel } from '@/ui/useRetryDelay';
import { useWorkTime } from '@/ui/useWorkTime';

export default function Devices() {
  const { dateTime, relativeTimeInSentence } = useWorkTime();
  const api = useApi();
  const online = useOnline();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<DeviceRow | null>(null);
  const [retryWait, delayRetry] = useRetryDelay();
  const devices = useQuery({ queryKey: ['devices'], queryFn: ({ signal }) => listDevices(api, signal), enabled: online, staleTime: 0 });
  const revoke = useMutation({
    mutationFn: async (id: string) => {
      try {
        await revokeDevice(api, id);
        return 'removed';
      } catch (error) {
        // The phone can lose the reply after the server has signed it out.
        if (!(error instanceof NetworkError || (error instanceof ApiError && error.status === 404))) throw error;
        // Replace any pre-revocation read. Only this fresh query can
        // confirm the result, including after a short Retry-After.
        const active = await devices.refetch({ cancelRefetch: true, throwOnError: true });
        if (!active.isSuccess || active.data.items.some(session => session.id === id)) throw error;
        return 'verified';
      }
    },
    onError: error => {
      if (error instanceof ApiError && error.status === 429 && error.retryAfterSeconds) {
        delayRetry(error.retryAfterSeconds);
      }
    },
    onSuccess: (result, id) => {
      if (result === 'removed') {
        void queryClient.cancelQueries({ queryKey: ['devices'] });
        queryClient.setQueryData<{ items: AuthSession[] }>(['devices'], current =>
          current && { items: current.items.filter(session => session.id !== id) });
        void queryClient.invalidateQueries({ queryKey: ['devices'] });
      }
      haptics.success();
      toast('Signed out of that device');
      setSelected(null);
    },
  });
  const items = deviceRows(devices.data?.items ?? [], dateTime);

  function returnToList() {
    if (revoke.isPending) return;
    setSelected(null);
    revoke.reset();
  }

  return (
    <>
      <TopBar title="Devices" onBack={selected ? returnToList : backToProfile} />
      <Screen
        topInset={false}
        scrollLabel={selected ? 'Device sign-out details' : 'Your devices'}
        refreshing={devices.isRefetching}
        onRefresh={online && !selected ? () => void devices.refetch() : undefined}
        contentStyle={{ paddingHorizontal: space.xxl }}
        footer={selected ? (
          <>
            <Button label={retryWait ? 'Try again in ' + waitLabel(retryWait) : 'Sign it out'} variant="danger" size="large"
              loading={revoke.isPending} disabled={!online || !!retryWait} block onPress={() => revoke.mutate(selected.id)} />
            <Button label="Keep signed in" variant="quiet" size="large" disabled={revoke.isPending} block onPress={returnToList} />
          </>
        ) : (
          <Button label={online ? 'Done' : 'Return to profile'} size="large" block onPress={backToProfile} />
        )}
      >
        {selected ? (
          <>
            {revoke.error ? (
              <Banner tone="danger">
                {revoke.error instanceof ApiError && revoke.error.status === 429 && revoke.error.retryAfterSeconds
                  ? 'Too many attempts. Sign-out wasn’t confirmed.' : describeError(revoke.error)}
              </Banner>
            ) : null}
            <DetailIntro
              icon={revoke.error ? undefined : 'logout'}
              tone="danger"
              title={deviceText.signOut(selected.name)}
              message={online
                ? 'This device will need a new code. Unsent work stays there until you sign back in.'
                : 'Reconnect to sign out this device. Your unsent work stays there.'}
            />
            <Text variant="bodyStrong">{deviceText.signedIn(selected.signedInAt)}</Text>
          </>
        ) : !online ? (
          <DetailIntro icon="wifi-off" title="Connect to see devices" message="You can manage signed-in devices when you’re online. Your offline work stays on this phone." />
        ) : (
          <>
            <Text variant="display" accessibilityRole="header">Signed-in devices</Text>
            <Text tone="secondary">Remove a device you no longer use.</Text>
            {devices.isPending ? <Loading label="Loading devices" /> : null}
            {devices.error ? (
              <>
                <Banner tone="danger">{describeError(devices.error)}</Banner>
                <Button label="Try again" variant="secondary" onPress={() => void devices.refetch()} />
              </>
            ) : null}
            <View>
              {items.map(device => {
                const active = deviceText.lastActive(relativeTimeInSentence(device.last_seen_at));
                const signedIn = deviceText.signedIn(device.signedInAt);
                return (
                  <View key={device.id}>
                    <ListRow
                      icon={device.kind === 'cookie' ? 'monitor' : 'cellphone'}
                      title={device.name}
                      subtitle={device.current ? active : `${signedIn}\n${active}`}
                      accessibilityLabel={[device.name, signedIn, active].join('. ')}
                      trailing={device.current ? <Tag label="This phone" tone="brand" /> : undefined}
                      onPress={device.current ? undefined : () => setSelected(device)}
                    />
                    <Divider />
                  </View>
                );
              })}
            </View>
            {items.length > 1 ? <Banner tone="info">Signing out another device won’t interrupt this visit.</Banner> : null}
          </>
        )}
      </Screen>
    </>
  );
}
