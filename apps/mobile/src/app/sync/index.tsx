import { router } from 'expo-router';
import { useEffect } from 'react';
import { View } from 'react-native';

import { draftLink, useDraftCount } from '@/features/me/draftCount';
import { RecordUnavailable, StorageUnavailable } from '@/features/RecordUnavailable';
import { openSavedPages, useSavedPageCount } from '@/features/library/savedPages';
import { backToProfile, DetailIntro, DetailLine } from '@/features/me/ProfileDetails';
import { CheckConnection } from '@/features/sync/CheckConnection';
import { useDisplayChanges } from '@/features/sync/displayChanges';
import { syncText } from '@/messages';
import { useData, useSyncState } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import type { OutboxRow } from '@/offline/outbox';
import { useOutboxRows } from '@/offline/useOutbox';
import { Button, Divider, type IconName, ListRow, Loading, Screen, space, Text } from '@/ui';
import { useNow } from '@/ui/clock';
import { TopBar } from '@/ui/TopBar';
import { useWorkTime } from '@/ui/useWorkTime';

function WaitingChanges({ title, rows }: { title: string; rows: OutboxRow[] }) {
  const { dateTime } = useWorkTime();
  const changes = useDisplayChanges(rows);
  if (!changes.length) return null;
  return (
    <View>
      <Text variant="kicker" tone="secondary" accessibilityRole="header">{title}</Text>
      {changes.map(({ row, label, site, savedAt }) => {
        const summary = [site, label.detail, savedAt && syncText.savedAt(savedAt)].filter(Boolean).join('\n');
        return <ListRow key={row.id} icon="cloud-upload-outline" title={label.title}
          subtitle={summary || dateTime(row.created_at, 'second')} />;
      })}
    </View>
  );
}

export default function SyncStatus() {
  const { syncTime } = useWorkTime();
  const sync = useSyncState();
  const { engine } = useData();
  const online = useOnline();
  const { rows, failed, loaded, retry } = useOutboxRows();
  const rejected = useDisplayChanges(rows.filter(row => row.status === 'needs_attention'));
  const cached = useSavedPageCount();
  const drafts = useDraftCount();
  const unfinished = draftLink(drafts);
  const now = useNow(sync.phase === 'backoff');
  useEffect(() => {
    if (sync.countsFailed) void engine.refreshCounts();
  }, [engine, sync.countsFailed]);
  function checkAgain() {
    if (sync.countsFailed) void engine.refreshCounts();
    retry();
  }
  if (failed) return <StorageUnavailable retry={checkAgain} />;
  if (!loaded) return <Loading label="Checking saved changes" />;
  if (sync.countsFailed && rows.length === 0) {
    return <RecordUnavailable title="Couldn’t confirm sync"
      message="Try again to check your saved work without sending it again." retry={checkAgain} topInset />;
  }
  const busy = sync.phase === 'uploading' || sync.phase === 'replaying' || sync.phase === 'reconciling';
  const queued = rows.filter((row) => row.status !== 'needs_attention');
  const wasSent = (row: OutboxRow) => row.status === 'syncing' || row.attempts > 0;
  const sent = queued.filter(wasSent);
  const unsent = queued.filter(row => !wasSent(row));
  const seconds = sync.nextAttemptAt ? Math.max(0, Math.ceil((sync.nextAttemptAt - now) / 1000)) : 0;
  const delayed = (sync.retryAllowedAt ?? 0) > now;
  let status: { title: string; message: string; icon: IconName; tone?: 'danger' | 'verified' };
  if (!online && queued.length) {
    status = { title: 'Saved work', message: 'We’ll send queued changes when you reconnect.', icon: 'wifi-off' };
  } else if (online && busy) {
    status = { title: 'Sending changes', message: queued.length ? 'Your changes stay on this phone until confirmed.' : 'Checking for updates.', icon: 'cloud-upload-outline' };
  } else if (online && sync.phase === 'backoff') {
    status = { title: `Trying again in ${seconds}s`, message: delayed ? 'The server asked us to wait. Your changes stay on this phone.' : sync.lastError ?? 'No response from the server. Your changes stay on this phone.', icon: 'clock-outline' };
  } else if (rejected.length) {
    status = { title: 'Needs attention', message: 'Review the changes the server could not accept. They stay on this phone until you resolve them.', icon: 'alert-circle-outline', tone: 'danger' };
  } else if (queued.length) {
    status = { title: 'Saved work', message: 'Your changes stay on this phone until the server confirms it has received them.', icon: 'cloud-upload-outline' };
  } else if (drafts.isError) {
    status = { title: 'Check saved work', message: 'Couldn’t count your drafts. Open drafts to try again.', icon: 'alert-circle-outline' };
  } else if (drafts.isPending || drafts.isFetching) {
    status = { title: 'Checking saved work', message: 'Looking for drafts on this phone.', icon: 'clock-outline' };
  } else if (unfinished) {
    status = { title: 'Saved drafts', message: 'Nothing is waiting to send. Open a draft to finish it.', icon: 'pencil-outline' };
  } else if (!online) {
    status = { title: 'Offline', message: 'Nothing is waiting to send. Reconnect to check for updates.', icon: 'wifi-off' };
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
            {!online ? <CheckConnection /> : queued.length > 0 ? (
              <Button label={delayed ? 'Waiting to retry' : sync.phase === 'backoff' ? 'Retry now' : 'Send waiting changes'}
                size="large" block loading={busy} disabled={delayed} onPress={send} testID="sync-now" />
            ) : null}
            <Button label="Done" variant={!online || queued.length > 0 ? 'quiet' : 'primary'} size="large" block onPress={backToProfile} />
          </>
        }
      >
        <DetailIntro {...status} />
        {unfinished ? <ListRow icon="pencil-outline" title={unfinished} onPress={() => router.push('/profile/drafts')} /> : null}
        <WaitingChanges title="Awaiting confirmation" rows={sent} />
        <WaitingChanges title="Waiting to send" rows={unsent} />
        {rejected.length ? (
          <View>
            <Text variant="kicker" tone="danger">Needs attention</Text>
            {rejected.map(({ row, label, site, savedAt }) => {
              const lines = [site, label.detail, savedAt && syncText.savedAt(savedAt)].filter(Boolean);
              return (
                <ListRow
                  key={row.id}
                  icon="alert-circle-outline"
                  title={label.title}
                  subtitle={lines.join('\n')}
                  accessibilityLabel={[label.title, ...lines].join(', ')}
                  danger
                  onPress={() => router.push({ pathname: '/sync/attention', params: { change: row.id } })}
                />
              );
            })}
          </View>
        ) : null}
        <View>
          {sync.lastSyncedAt ? <DetailLine label="Last sync" value={syncTime(sync.lastSyncedAt)} /> : null}
          <DetailLine label="Waiting" value={queued.length ? `${queued.length} ${queued.length === 1 ? 'change' : 'changes'}` : 'None'} />
          <ListRow title="Saved manual pages" subtitle={cached.data !== undefined ? String(cached.data) : undefined} onPress={openSavedPages} />
          <Divider />
        </View>
      </Screen>
    </>
  );
}
