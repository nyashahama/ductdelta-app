import { router } from 'expo-router';
import { useEffect } from 'react';
import { View } from 'react-native';

import { draftLink, useDraftCount } from '@/features/me/draftCount';
import { RecordUnavailable, StorageUnavailable } from '@/features/RecordUnavailable';
import { openSavedPages, useSavedPageCount } from '@/features/library/savedPages';
import { backToProfile, DetailIntro, DetailLine } from '@/features/me/ProfileDetails';
import { CheckConnection } from '@/features/sync/CheckConnection';
import { useDisplayChanges } from '@/features/sync/displayChanges';
import { commonText, draftText, profileText, syncText } from '@/messages';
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
  if (!loaded) return <Loading label={syncText.checkingChanges} />;
  if (sync.countsFailed && rows.length === 0) {
    return <RecordUnavailable title={syncText.unconfirmed}
      message={syncText.checkWithoutResending} retry={checkAgain} topInset />;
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
    status = { title: syncText.savedWork, message: syncText.sendWhenOnline, icon: 'wifi-off' };
  } else if (online && busy) {
    status = { title: syncText.sending, message: queued.length ? syncText.untilConfirmed : syncText.checkingUpdates, icon: 'cloud-upload-outline' };
  } else if (online && sync.phase === 'backoff') {
    const message = sync.waitingForSpeech ? syncText.speechDelay(sync.pending)
      : delayed ? syncText.serverWait : sync.lastError ?? syncText.noReply;
    status = { title: syncText.tryingIn(seconds), message, icon: 'clock-outline' };
  } else if (rejected.length) {
    status = { title: syncText.needsAttention, message: syncText.reviewRefused, icon: 'alert-circle-outline', tone: 'danger' };
  } else if (queued.length) {
    status = { title: syncText.savedWork, message: syncText.unconfirmedWork, icon: 'cloud-upload-outline' };
  } else if (drafts.isError) {
    status = { title: syncText.checkSaved, message: syncText.checkDrafts, icon: 'alert-circle-outline' };
  } else if (drafts.isPending || drafts.isFetching) {
    status = { title: syncText.checkingSaved, message: syncText.lookingForDrafts, icon: 'clock-outline' };
  } else if (unfinished) {
    status = { title: draftText.saved, message: syncText.emptyWithDrafts, icon: 'pencil-outline' };
  } else if (!online) {
    status = { title: commonText.offline, message: syncText.emptyOffline, icon: 'wifi-off' };
  } else {
    status = { title: syncText.caughtUp, message: syncText.savedToAccount, icon: 'check-all', tone: 'verified' };
  }

  function send() {
    void engine.trigger('manual');
  }

  return (
    <>
      <TopBar title={syncText.onPhone} onBack={backToProfile} />
      <Screen
        topInset={false}
        contentStyle={{ paddingHorizontal: space.xxl }}
        footer={
          <>
            {!online ? <CheckConnection /> : queued.length > 0 ? (
              <Button label={delayed ? syncText.waitingRetry : sync.phase === 'backoff' ? syncText.retryNow : syncText.sendNow}
                size="large" block loading={busy} disabled={delayed} onPress={send} testID="sync-now" />
            ) : null}
            <Button label={commonText.done} variant={!online || queued.length > 0 ? 'quiet' : 'primary'} size="large" block onPress={backToProfile} />
          </>
        }
      >
        <DetailIntro {...status} />
        {unfinished ? <ListRow icon="pencil-outline" title={unfinished} onPress={() => router.push('/profile/drafts')} /> : null}
        <WaitingChanges title={sync.waitingForSpeech ? syncText.savedRecordings : syncText.awaiting} rows={sent} />
        <WaitingChanges title={syncText.waitingToSend} rows={unsent} />
        {rejected.length ? (
          <View>
            <Text variant="kicker" tone="danger">{syncText.needsAttention}</Text>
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
          {sync.lastSyncedAt ? <DetailLine label={syncText.lastSync} value={syncTime(sync.lastSyncedAt)} /> : null}
          <DetailLine label={syncText.waiting} value={queued.length ? syncText.changeCount(queued.length) : commonText.none} />
          <ListRow title={profileText.manualPages} subtitle={cached.data !== undefined ? String(cached.data) : undefined} onPress={openSavedPages} />
          <Divider />
        </View>
      </Screen>
    </>
  );
}
