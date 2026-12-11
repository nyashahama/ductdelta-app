import { StyleSheet, View } from 'react-native';

import type { JobDetail } from '@/api/schemas';
import type { Cached } from '@/offline/cache';
import { useOnline } from '@/offline/network';
import { equipmentName, jobStatusLook, relativeTime, sessionStatusLabel } from '@/ui/format';
import { color, Icon, PressableScale, Skeleton, space, Tag, Text } from '@/ui';

import type { JobListItem } from './queries';

const delivery = {
  waiting: { label: 'Waiting to send', tone: 'dark', icon: 'cloud-upload-outline' },
  rejected: { label: 'Not accepted', tone: 'danger', icon: 'alert-circle-outline' },
  saved: { label: 'Saved copy', tone: 'neutral', icon: 'cloud-off-outline' },
} as const;

const pendingLabels = { cancel: 'Cancelling', close: 'Closing' } as const;

export function JobRow({ job, detail, onPress }: { job: JobListItem; detail?: Cached<JobDetail>; onPress: () => void }) {
  const online = useOnline();
  const status = jobStatusLook(job.status);
  const statusLabel = job.pending ? pendingLabels[job.pending] : status.label;
  const name = equipmentName(detail?.asset);
  const site = detail?.asset?.site_name;
  const title = job.reported_fault?.trim() || name || 'No fault reported';
  const unit = [site, name !== title ? name : null].filter(Boolean).join(' · ') || (!job.asset_id ? 'Unit not identified' : null);
  const session = detail?.session;
  const done = job.status === 'closed' || job.status === 'cancelled' || !!job.pending;
  const progress = session && !done ? [session.step_count ? `Step ${session.step_count}` : null, sessionStatusLabel(session.status)].filter(Boolean).join(' · ') : null;
  let sync: (typeof delivery)[keyof typeof delivery] | undefined = job.local ? delivery[job.local] : undefined;
  if (!sync && job.pending) sync = delivery.waiting;
  if (!sync && detail?._offline && online) sync = delivery.saved;
  const age = relativeTime(job.opened_at);

  return (
    <PressableScale
      depth={0.99}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[title, unit, statusLabel, age, progress, sync?.label].filter(Boolean).join('. ')}
      style={styles.row}
      testID={`job-${job.id}`}
    >
      <View style={styles.statusLine}>
        <Text variant="footnote" tone={done ? 'muted' : 'action'} style={styles.status}>
          {statusLabel}
        </Text>
        <Text variant="footnote" tone="muted">{age}</Text>
      </View>
      <View style={styles.subject}>
        <Text variant="title3" style={styles.title} numberOfLines={3}>{title}</Text>
        <Icon name="chevron-right" size={22} tint={color.text.muted} />
      </View>
      {unit ? <Text variant="subhead" tone="secondary">{unit}</Text> : null}
      {progress ? <Text variant="footnote" tone="action">{progress}</Text> : null}
      {sync ? <Tag {...sync} /> : null}
    </PressableScale>
  );
}

export function JobRowSkeleton() {
  return (
    <View style={styles.row}>
      <Skeleton width="32%" height={14} />
      <Skeleton width="78%" height={24} />
      <Skeleton width="48%" height={16} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingVertical: space.lg, gap: space.xs, borderBottomWidth: 1, borderBottomColor: color.border.subtle },
  statusLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: space.md },
  status: { fontWeight: '700' },
  subject: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title: { flex: 1 },
});
