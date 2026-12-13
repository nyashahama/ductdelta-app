import { router } from 'expo-router';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { useSignedIn } from '@/auth/session';
import { appVersion } from '@/config';
import { openSavedPages, useSavedPageCount } from '@/features/library/savedPages';
import { draftLink, useDraftCount } from '@/features/me/draftCount';
import { roleLabels } from '@/features/me/ProfileDetails';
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
  const clearQueue = checking ? 'Checking saved work' : drafts.isError ? 'Check saved work'
    : unfinished ? 'Saved drafts' : 'Everything synced';
  const title = sync.countsFailed ? 'Check saved work'
    : !online ? (compact ? 'Offline' : 'Saved on this phone')
    : busy ? 'Sending changes' : attention ? 'Needs attention' : queued ? 'Waiting to send' : clearQueue;
  const alert = sync.countsFailed || drafts.isError || attention > 0;
  const icon = !online ? 'wifi-off' : alert ? 'alert-circle-outline'
    : busy || queued || checking ? 'cloud-sync-outline' : unfinished ? 'pencil-outline' : 'check-all';
  const statusColor = !online ? color.safety.text : color.text.inverse;
  const detailColor = !online ? color.safety.text : '#C6D0E2';
  const showDrafts = compact && !!unfinished;
  const showCounts = !online || attention > 0 || queued > 0 || showDrafts;
  const details = sync.countsFailed
    ? [{ title: online ? 'On this phone' : 'Offline', value: 'Couldn’t count changes' }]
    : showCounts
      ? [{ title: busy && online ? 'Pending' : 'Waiting', value: String(queued) }, { title: 'Needs attention', value: String(attention) }]
      : [
        sync.lastSyncedAt ? { title: 'Last sync', value: syncTime(sync.lastSyncedAt) } : { title: 'Waiting', value: 'None' },
        { title: 'Available offline', value: savedPages.data === undefined ? '—' : `${savedPages.data} ${savedPages.data === 1 ? 'page' : 'pages'}` },
      ];

  if (showDrafts) details.push({ title: 'Drafts', value: drafts.isError ? '—' : String(drafts.data) });
  const summary = details.map(({ title, value }) => `${title}, ${value === '—' ? 'unavailable' : value}`).join('. ');

  return (
    <Screen contentStyle={[styles.content, compact && styles.compactContent]}>
      <LargeHeader
        title="Profile"
        trailing={
          <View style={styles.signOut}>
            <IconButton icon="logout" label="Sign out" onPress={() => router.push('/profile/sign-out')} testID="sign-out" />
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
        accessibilityLabel={`Sync status: ${title}. ${summary}`}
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
              title={`${attention} need${attention === 1 ? 's' : ''} your attention`}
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
        <ListRow icon="book-open-page-variant-outline" title="Saved pages" onPress={openSavedPages} />
        <Divider />
        <ListRow icon="cellphone" title="Signed-in devices" onPress={() => router.push('/profile/devices')} />
        <Divider />
        <ListRow icon="tune-variant" title="App details" onPress={() => router.push('/profile/about')} />
      </View>
      <Text variant="footnote" tone="secondary" style={styles.version}>{`DUCTDELTA    /    ${appVersion}`}</Text>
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
