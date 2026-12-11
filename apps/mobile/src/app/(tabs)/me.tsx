import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { describeError } from '@/api/errors';
import { listDevices, revokeDevice } from '@/api/endpoints';
import type { AuthSession, User } from '@/api/schemas';
import { useApi, useSession, useSignedIn } from '@/auth/session';
import { appVersion } from '@/config';
import { deviceName } from '@/features/me/deviceName';
import { useData, useSyncState } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, Button, Card, color, haptics, Icon, LargeHeader, ListRow, radius, Screen, SectionHeader, Sheet, space, Tag, Text, useToast } from '@/ui';
import { useNow } from '@/ui/clock';
import { relativeTime } from '@/ui/format';

const roleLabels: Record<User['role'], string> = { tech: 'Technician', lead: 'Lead', admin: 'Admin' };

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase() || '?';
}

function megabytes(bytes: number): string {
  return bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;
}

function SyncCard() {
  const sync = useSyncState();
  const { engine } = useData();
  const online = useOnline();
  const now = useNow(sync.phase === 'backoff');
  const busy = sync.phase === 'uploading' || sync.phase === 'replaying' || sync.phase === 'reconciling';
  let title: string;
  let detail: string;
  let icon: 'cloud-check-outline' | 'cloud-off-outline' | 'cloud-sync-outline' | 'cloud-alert-outline' = 'cloud-check-outline';
  if (!online) {
    icon = 'cloud-off-outline';
    title = sync.pending > 0 ? `${sync.pending} change${sync.pending === 1 ? '' : 's'} saved on this phone` : 'Offline';
    detail = 'They send by themselves when you are back online.';
  } else if (busy) {
    icon = 'cloud-sync-outline';
    title = 'Sending…';
    detail = `${sync.pending} left to send.`;
  } else if (sync.phase === 'backoff') {
    icon = 'cloud-alert-outline';
    title = `${sync.pending} waiting to send`;
    const seconds = sync.nextAttemptAt ? Math.max(0, Math.ceil((sync.nextAttemptAt - now) / 1000)) : 0;
    detail = `${sync.lastError ?? 'The server did not answer.'} Trying again in ${seconds}s.`;
  } else if (sync.pending > 0) {
    icon = 'cloud-sync-outline';
    title = `${sync.pending} waiting to send`;
    detail = 'Sending shortly.';
  } else {
    title = 'Everything is sent';
    detail = sync.lastSyncedAt ? `Last sent ${relativeTime(new Date(sync.lastSyncedAt).toISOString()).toLowerCase()}.` : 'Nothing is waiting on this phone.';
  }
  return (
    <Card style={styles.syncCard}>
      <View style={styles.syncTop}>
        <View style={styles.syncIcon}>{busy ? <ActivityIndicator color={color.action.primary} /> : <Icon name={icon} size={26} tint={color.action.primary} />}</View>
        <View style={styles.flex}>
          <Text variant="headline">{title}</Text>
          <Text variant="callout" tone="secondary">
            {detail}
          </Text>
        </View>
      </View>
      {sync.pending > 0 && online ? (
        <Button
          label="Send now"
          icon="send"
          variant="secondary"
          loading={busy}
          onPress={() => {
            haptics.tap();
            void engine.trigger('manual');
          }}
          testID="sync-now"
        />
      ) : null}
      {sync.needsAttention > 0 ? (
        <ListRow
          icon="alert-circle-outline"
          title={`${sync.needsAttention} need${sync.needsAttention === 1 ? 's' : ''} your attention`}
          subtitle="The server could not accept these changes."
          onPress={() => router.push('/sync/attention')}
          testID="needs-attention"
        />
      ) : null}
    </Card>
  );
}

function Devices() {
  const api = useApi();
  const online = useOnline();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [revoking, setRevoking] = useState<AuthSession | null>(null);
  const devices = useQuery({ queryKey: ['devices'], queryFn: () => listDevices(api), enabled: online, staleTime: 60_000 });
  const revoke = useMutation({
    mutationFn: (id: string) => revokeDevice(api, id),
    onSuccess: () => {
      haptics.success();
      toast('Signed out of that device');
      void queryClient.invalidateQueries({ queryKey: ['devices'] });
    },
    onError: (error) => toast(describeError(error)),
  });

  const items = [...(devices.data?.items ?? [])].sort((a, b) => Number(b.current) - Number(a.current) || b.last_seen_at.localeCompare(a.last_seen_at));
  return (
    <>
      <SectionHeader title="Signed-in devices" />
      {!online ? (
        <Text variant="callout" tone="secondary">
          Connect to see where you are signed in.
        </Text>
      ) : devices.isPending ? (
        <ActivityIndicator color={color.action.primary} />
      ) : devices.error ? (
        <Banner tone="danger">{describeError(devices.error)}</Banner>
      ) : (
        <View style={styles.devices}>
          {items.map((device) => (
            <View key={device.id} style={styles.device}>
              <Icon name={device.kind === 'cookie' ? 'monitor' : 'cellphone'} size={24} tint={color.text.secondary} />
              <View style={styles.flex}>
                <View style={styles.deviceTitle}>
                  <Text variant="bodyStrong">{deviceName(device.kind, device.user_agent)}</Text>
                  {device.current ? <Tag label="This phone" tone="brand" /> : null}
                </View>
                <Text variant="footnote" tone="secondary">{`Active ${relativeTime(device.last_seen_at).toLowerCase()}`}</Text>
              </View>
              {!device.current ? <Button label="Sign out" variant="quiet" onPress={() => setRevoking(device)} /> : null}
            </View>
          ))}
        </View>
      )}
      <Sheet
        visible={revoking !== null}
        onClose={() => setRevoking(null)}
        title="Sign out of this device?"
        subtitle={revoking ? `${deviceName(revoking.kind, revoking.user_agent)}, active ${relativeTime(revoking.last_seen_at).toLowerCase()}. Anything not yet sent from it stays on that device until someone signs in there again.` : undefined}
        footer={
          <View style={styles.sheetActions}>
            <Button
              label="Sign it out"
              variant="danger"
              size="large"
              block
              onPress={() => {
                if (revoking) {
                  revoke.mutate(revoking.id);
                }
                setRevoking(null);
              }}
            />
            <Button label="Cancel" variant="secondary" size="large" block onPress={() => setRevoking(null)} />
          </View>
        }
      />
    </>
  );
}

export default function Me() {
  const { user, tenant } = useSignedIn();
  const { signOut } = useSession();
  const { cache } = useData();
  const sync = useSyncState();
  const [confirming, setConfirming] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const storage = useQuery({
    queryKey: ['storage'],
    queryFn: async () => ({ pages: await cache.pageCount(), bytes: await cache.pageImageBytes() }),
    staleTime: 30_000,
  });
  const unsent = sync.pending + sync.needsAttention;

  return (
    <Screen>
      <LargeHeader title="Me" />
      <View style={styles.profile}>
        <View style={styles.avatar}>
          <Text variant="title2" tone="inverse" chrome>
            {initials(user.name)}
          </Text>
        </View>
        <View style={styles.flex}>
          <Text variant="title2">{user.name}</Text>
          <Text variant="callout" tone="secondary" numberOfLines={1}>
            {user.email}
          </Text>
          <View style={styles.tags}>
            <Tag label={roleLabels[user.role]} tone="brand" />
            <Tag label={tenant.name} icon="domain" />
          </View>
        </View>
      </View>

      <SectionHeader title="Sync" />
      <SyncCard />

      <SectionHeader title="On this phone" />
      <Card style={styles.storage}>
        <Icon name="book-open-page-variant-outline" size={24} tint={color.text.secondary} />
        <View style={styles.flex}>
          <Text variant="bodyStrong">{storage.data ? `${storage.data.pages} manual pages saved` : 'Manual pages'}</Text>
          <Text variant="footnote" tone="secondary">
            {storage.data && storage.data.bytes > 0 ? `${megabytes(storage.data.bytes)} of page images, for the units on your jobs.` : 'Saved for the units on your jobs, for use offline.'}
          </Text>
        </View>
      </Card>

      <Devices />

      <SectionHeader title="About" />
      <Text variant="callout" tone="secondary">{`DuctDelta ${appVersion}`}</Text>

      <Button label="Sign out" icon="logout" variant="danger" size="large" block loading={leaving} onPress={() => setConfirming(true)} style={styles.signOut} testID="sign-out" />

      <Sheet
        visible={confirming}
        onClose={() => setConfirming(false)}
        title={unsent > 0 ? `${unsent} change${unsent === 1 ? ' has' : 's have'} not been sent` : 'Sign out?'}
        subtitle={
          unsent > 0
            ? 'Signing out deletes them from this phone, with their photos and recordings. Stay signed in until they send to keep them.'
            : 'Saved jobs and manual pages are removed from this phone.'
        }
        footer={
          <View style={styles.sheetActions}>
            <Button
              label={unsent > 0 ? 'Delete and sign out' : 'Sign out'}
              variant="danger"
              size="large"
              block
              loading={leaving}
              onPress={() => {
                setLeaving(true);
                setConfirming(false);
                void signOut().finally(() => setLeaving(false));
              }}
              testID="confirm-sign-out"
            />
            <Button label="Stay signed in" variant="secondary" size="large" block onPress={() => setConfirming(false)} />
          </View>
        }
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  profile: { flexDirection: 'row', alignItems: 'center', gap: space.lg, backgroundColor: color.bg.surface, padding: space.lg, borderRadius: radius.card },
  avatar: { width: 72, height: 72, borderRadius: 36, backgroundColor: color.action.primary, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1, gap: 2 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xs },
  syncCard: { gap: space.md },
  syncTop: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  syncIcon: { width: 48, height: 48, borderRadius: 14, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  storage: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  devices: { gap: space.sm },
  device: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.card, backgroundColor: color.bg.surface },
  deviceTitle: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  sheetActions: { gap: space.sm },
  signOut: { marginTop: space.xl },
});
