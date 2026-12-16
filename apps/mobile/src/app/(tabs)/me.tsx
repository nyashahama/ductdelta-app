import { router } from 'expo-router';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { useSignedIn } from '@/auth/session';
import { appVersion } from '@/config';
import { openSavedPages, useSavedPageCount } from '@/features/library/savedPages';
import { draftLink, useDraftCount } from '@/features/me/draftCount';
import { roleLabels } from '@/features/me/ProfileDetails';
import { commonText, deviceText, draftText, profileText, syncText } from '@/messages';
import { useSyncState } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { color, Divider, Icon, IconButton, LargeHeader, ListRow, PressableScale, Screen, space, Text } from '@/ui';
import { ProfileAvatar } from '@/features/me/ProfileAvatar';
import { useWorkTime } from '@/ui/useWorkTime';

export default function Me() {
  const { syncTime } = useWorkTime();
  const { user, tenant } = useSignedIn();
  const online = useOnline();
  const { width, fontScale } = useWindowDimensions();
  const compact = width / fontScale < 290;
  const sync = useSyncState();
  const savedPages = useSavedPageCount();
  const drafts = useDraftCount();
  const unfinished = draftLink(drafts);
  const attention = sync.countsFailed ? 0 : sync.needsAttention;
  const queued = sync.pending;
  const busy = sync.phase === 'uploading' || sync.phase === 'replaying' || sync.phase === 'reconciling';
  const checking = drafts.isPending || drafts.isFetching;
  const clearQueue = checking ? syncText.checkingSaved : drafts.isError ? syncText.checkSaved
    : unfinished ? draftText.saved : syncText.synced;
  const title = sync.countsFailed ? syncText.checkSaved
    : !online ? (compact ? commonText.offline : syncText.savedOnPhone)
    : busy ? syncText.sending : attention ? syncText.needsAttention
    : sync.waitingForSpeech ? syncText.transcriptPending(queued)
    : queued ? syncText.waitingToSend : clearQueue;
  const alert = sync.countsFailed || drafts.isError || attention > 0;
  const icon = !online ? 'wifi-off' : alert ? 'alert-circle-outline'
    : busy || queued || checking ? 'cloud-sync-outline' : unfinished ? 'pencil-outline' : 'check-all';
  const statusColor = !online ? color.safety.text : color.text.inverse;
  const detailColor = !online ? color.safety.text : '#C6D0E2';
  const showDrafts = compact && !!unfinished;
  const showCounts = !online || attention > 0 || queued > 0 || showDrafts;
  const details: { title: string; value: string }[] = sync.countsFailed
    ? [{ title: online ? syncText.onPhone : commonText.offline, value: syncText.countFailed }]
    : showCounts
      ? [{ title: busy && online ? syncText.pending : syncText.waiting, value: String(queued) }, { title: syncText.needsAttention, value: String(attention) }]
      : [
        sync.lastSyncedAt ? { title: syncText.lastSync, value: syncTime(sync.lastSyncedAt) } : { title: syncText.waiting, value: commonText.none },
        { title: commonText.availableOffline, value: savedPages.data === undefined ? '—' : commonText.pageCount(savedPages.data) },
      ];

  if (showDrafts) details.push({ title: draftText.title, value: drafts.isError ? '—' : String(drafts.data) });
  const summary = details.map(({ title, value }) => profileText.spokenValue(title, value)).join('. ');

  return (
    <Screen contentStyle={[styles.content, compact && styles.compactContent]}>
      <LargeHeader
        title={commonText.profile}
        trailing={
          <View style={styles.signOut}>
            <IconButton icon="logout" label={profileText.signOut} onPress={() => router.push('/profile/sign-out')} testID="sign-out" />
          </View>
        }
      />
      <View style={[styles.profile, compact && styles.compactProfile]}>
        <ProfileAvatar large={!compact} />
        <View style={styles.flex}>
          <Text variant={compact ? 'headline' : 'title2'}>{user.name}</Text>
          <Text variant={compact ? 'footnote' : 'body'} tone="secondary">{roleLabels[user.role]}</Text>
          <Text variant={compact ? 'footnote' : 'subhead'} tone="action">{tenant.name}</Text>
        </View>
      </View>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={syncText.statusLabel(title, summary)}
        onPress={() => router.push('/sync')}
        style={[styles.syncCard, compact && styles.compactCard, !online && styles.offline]}
      >
        <View style={styles.syncTop}>
          <Icon name={icon} size={25} tint={!online ? statusColor : alert ? color.unverified.bg : '#91F5D0'} />
          <Text variant={compact ? 'headline' : 'title3'} style={[styles.flex, { color: statusColor }]}>{title}</Text>
          <Icon name="arrow-top-right" size={19} tint={statusColor} />
        </View>
        <View style={[styles.syncDetails, compact && styles.stacked, { borderTopColor: !online ? color.safety.border : '#343E50' }]}>
          {details.map((detail) => (
            <View key={detail.title} style={compact ? styles.detailRow : styles.flex}>
              <Text variant="footnote" style={{ color: detailColor }}>{detail.title}</Text>
              <Text variant="subhead" style={{ color: statusColor }}>{detail.value}</Text>
            </View>
          ))}
        </View>
      </PressableScale>
      <View>
        {attention > 0 ? (
          <>
            <ListRow
              icon="alert-circle-outline"
              title={syncText.needsReview(attention)}
              danger
              onPress={() => router.push('/sync/attention')}
              testID="needs-attention"
            />
            <Divider />
          </>
        ) : null}
        {unfinished ? (
          <>
            <ListRow icon="pencil-outline" title={unfinished} onPress={() => router.push('/profile/drafts')} />
            <Divider />
          </>
        ) : null}
        {user.role !== 'tech' && <>
          <ListRow icon="inbox-outline" title="Lead inbox" onPress={() => router.push('/help')} />
          <Divider />
        </>}
        <ListRow icon="book-open-page-variant-outline" title={commonText.savedPages} onPress={openSavedPages} />
        <Divider />
        <ListRow icon="cellphone" title={deviceText.signedInDevices} onPress={() => router.push('/profile/devices')} />
        <Divider />
        <ListRow icon="tune-variant" title={profileText.details} onPress={() => router.push('/profile/about')} />
      </View>
      <Text variant="footnote" tone="secondary" style={styles.version}>{profileText.versionMark(appVersion)}</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: space.xxl, gap: 15 },
  compactContent: { gap: space.md, paddingTop: space.sm },
  signOut: { borderRadius: 24, backgroundColor: color.bg.surface, alignSelf: 'center' },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 17, marginBottom: space.sm },
  compactProfile: { gap: space.sm, marginBottom: 0 },
  flex: { flex: 1, gap: space.xs },
  syncCard: { minHeight: 126, paddingHorizontal: 17, paddingVertical: 15, backgroundColor: color.offline.bg, borderRadius: 20, gap: space.sm },
  compactCard: { paddingVertical: 10, paddingHorizontal: space.md, gap: space.xs },
  stacked: { flexDirection: 'column', gap: space.xs, paddingTop: space.xs },
  detailRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: space.sm },
  offline: { backgroundColor: color.safety.bg },
  syncTop: { flexDirection: 'row', alignItems: 'center', minHeight: 35, gap: 10 },
  syncDetails: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, paddingTop: space.md, gap: space.lg },
  version: { fontFamily: 'GeistMono-500', fontWeight: 'normal', letterSpacing: 0.55 },
});
