import { router } from 'expo-router';
import { View } from 'react-native';

import { backToProfile, DetailIntro, DetailLine, openSavedPages, useSavedPageCount } from '@/features/me/ProfileDetails';
import { describeMutation } from '@/features/sync/describeMutation';
import { useData, useSyncState } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { useOutboxRows } from '@/offline/useOutbox';
import { Button, Divider, type IconName, ListRow, Screen, space, Text } from '@/ui';
import { useNow } from '@/ui/clock';
import { TopBar } from '@/ui/TopBar';

export default function SyncStatus() {
  const sync = useSyncState();
  const { engine } = useData();
  const online = useOnline();
  const { rows } = useOutboxRows();
  const cached = useSavedPageCount();
  const now = useNow(sync.phase === 'backoff');
  const busy = sync.phase === 'uploading' || sync.phase === 'replaying' || sync.phase === 'reconciling';
  const queued = rows.filter((row) => row.status !== 'needs_attention');
  const rejected = rows.filter((row) => row.status === 'needs_attention');
  const seconds = sync.nextAttemptAt ? Math.max(0, Math.ceil((sync.nextAttemptAt - now) / 1000)) : 0;
  let status: { title: string; message: string; icon: IconName; tone?: 'danger' | 'verified' };
  if (!online) {
    status = { title: 'Saved work', message: 'This phone keeps a copy until the server confirms it was received.', icon: 'wifi-off' };
  } else if (busy) {
    status = { title: 'Sending changes', message: `${sync.pending} left to send.`, icon: 'cloud-upload-outline' };
  } else if (sync.phase === 'backoff') {
    status = { title: `Trying again in ${seconds}s`, message: sync.lastError ?? 'No response from the server. Your changes stay on this phone.', icon: 'clock-outline' };
  } else if (sync.needsAttention) {
    status = { title: 'Needs attention', message: 'Review the changes the server could not accept. They stay on this phone until you resolve them.', icon: 'alert-circle-outline', tone: 'danger' };
  } else if (sync.pending) {
    status = { title: 'Waiting to send', message: 'Your changes stay on this phone until the server confirms it has received them.', icon: 'cloud-upload-outline' };
  } else {
    status = { title: 'All caught up', message: 'Changes from this phone are saved to your account.', icon: 'check-all', tone: 'verified' };
  }

  function send() {
    void engine.trigger('manual');
  }

  return (
    <>
      <TopBar title="On this phone" onBack={backToProfile} />
      <Screen
        topInset={false}
        contentStyle={{ paddingHorizontal: space.xxl }}
        footer={
          <>
            {online && sync.pending > 0 ? <Button label={sync.phase === 'backoff' ? 'Retry now' : 'Send waiting changes'} size="large" block loading={busy} onPress={send} testID="sync-now" /> : null}
            <Button label="Done" variant={online && sync.pending > 0 ? 'quiet' : 'primary'} size="large" block onPress={backToProfile} />
          </>
        }
      >
        <DetailIntro {...status} />
        {queued.length ? (
          <View>
            <Text variant="kicker" tone="secondary">Waiting to send</Text>
            {queued.map((row) => {
              const item = describeMutation(row);
              return <ListRow key={row.id} icon="cloud-upload-outline" title={item.title} subtitle={item.detail ?? undefined} />;
            })}
          </View>
        ) : null}
        {sync.needsAttention ? (
          <View>
            <Text variant="kicker" tone="danger">Needs attention</Text>
            {rejected.length ? rejected.map((row) => {
              const item = describeMutation(row);
              return (
                <ListRow
                  key={row.id}
                  icon="alert-circle-outline"
                  title={item.title}
                  subtitle={item.detail ?? undefined}
                  danger
                  onPress={() => router.push({ pathname: '/sync/attention', params: { change: row.id } })}
                />
              );
            }) : <ListRow icon="alert-circle-outline" title="Review rejected changes" danger onPress={() => router.push('/sync/attention')} />}
          </View>
        ) : null}
        <View>
          <DetailLine label="Last sync" value={sync.lastSyncedAt ? new Date(sync.lastSyncedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '—'} />
          <DetailLine label="Waiting" value={sync.pending ? `${sync.pending} ${sync.pending === 1 ? 'change' : 'changes'}` : 'None'} />
          <ListRow title="Saved manual pages" subtitle={cached.data !== undefined ? String(cached.data) : undefined} onPress={openSavedPages} />
          <Divider />
        </View>
        {online && !sync.pending ? <ListRow icon="refresh" title="Sync again" onPress={send} testID="sync-now" /> : null}
      </Screen>
    </>
  );
}
