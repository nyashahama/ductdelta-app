import { StyleSheet, View } from 'react-native';

import type { JobDetail } from '@/api/schemas';
import type { Cached } from '@/offline/cache';
import { useOnline } from '@/offline/network';
import { equipmentName, jobStatusLook, relativeTime, sessionStatusLabel } from '@/ui/format';
import { Card, color, Icon, Skeleton, space, Tag, Text } from '@/ui';

import type { JobListItem } from './queries';

const pendingLook = {
  cancel: { label: 'Cancelling', tone: 'neutral', icon: 'close-circle-outline' },
  close: { label: 'Closing', tone: 'neutral', icon: 'check-circle-outline' },
} as const;

export function JobRow({ job, detail, onPress }: { job: JobListItem; detail?: Cached<JobDetail>; onPress: () => void }) {
  const online = useOnline();
  const status = job.pending ? pendingLook[job.pending] : jobStatusLook(job.status);
  const name = equipmentName(detail?.asset);
  const site = detail?.asset?.site_name;
  const session = detail?.session;
  const done = job.status === 'closed' || job.status === 'cancelled' || !!job.pending;
  const title = name ?? (job.asset_id ? null : 'Unit not identified');
  const waiting = job.local === 'waiting' || !!job.pending;
  // Offline, the banner above the list already says these are saved copies.
  const savedCopy = !!detail?._offline && !waiting && online;
  return (
    <Card
      tone="outline"
      onPress={onPress}
      accessibilityLabel={`${title ?? 'Job'}. ${status.label}. ${job.reported_fault ?? 'No fault reported'}`}
      style={[styles.card, done && styles.done]}
      testID={`job-${job.id}`}
    >
      <View style={styles.top}>
        <View style={[styles.tile, done && styles.tileDone]}>
          <Icon name={job.asset_id ? 'hvac' : 'help-circle-outline'} size={24} tint={done ? color.text.muted : color.action.primary} />
        </View>
        <View style={styles.heading}>
          {title ? (
            <Text variant="headline" numberOfLines={2}>
              {title}
            </Text>
          ) : (
            <Skeleton width="60%" height={20} />
          )}
          <Text variant="subhead" tone="secondary" numberOfLines={1}>
            {site ?? (job.asset_id ? ' ' : done ? 'No unit recorded' : 'Identify it to start a diagnosis')}
          </Text>
        </View>
        <Tag label={status.label} tone={status.tone} />
      </View>
      {job.reported_fault ? (
        <Text variant="callout" numberOfLines={2}>
          {job.reported_fault}
        </Text>
      ) : null}
      <View style={styles.meta}>
        <Icon name="clock-outline" size={16} tint={color.text.muted} />
        <Text variant="footnote" tone="muted">
          {relativeTime(job.opened_at)}
        </Text>
        {session && !done ? (
          <>
            <Text variant="footnote" tone="muted">
              ·
            </Text>
            <Text variant="footnote" tone="action" style={styles.sessionText}>
              {session.status === 'active' && session.step_count ? `Step ${session.step_count} · ` : ''}
              {sessionStatusLabel(session.status)}
            </Text>
          </>
        ) : null}
        <View style={styles.flex} />
        {waiting ? <Tag label="Waiting to send" tone="dark" icon="cloud-upload-outline" /> : null}
        {job.local === 'rejected' ? <Tag label="Not accepted" tone="danger" icon="alert-circle-outline" /> : null}
        {savedCopy ? <Tag label="Saved copy" tone="neutral" icon="cloud-off-outline" /> : null}
      </View>
    </Card>
  );
}

export function JobRowSkeleton() {
  return (
    <Card tone="outline" style={styles.card}>
      <View style={styles.top}>
        <Skeleton width={44} height={44} radiusSize={12} />
        <View style={styles.heading}>
          <Skeleton width="55%" height={18} />
          <Skeleton width="35%" height={14} />
        </View>
      </View>
      <Skeleton width="90%" height={16} />
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.md },
  done: { backgroundColor: color.bg.surface, borderColor: color.bg.surface },
  top: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  tile: { width: 44, height: 44, borderRadius: 12, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  tileDone: { backgroundColor: color.bg.sunken },
  heading: { flex: 1, gap: 2 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: space.xs, flexWrap: 'wrap' },
  sessionText: { fontWeight: '700' },
  flex: { flex: 1 },
});
