import { StyleSheet, View } from 'react-native';

import { List } from 'react-native-paper';

import type { JobDetail } from '@/api/schemas';
import type { Cached } from '@/offline/cache';
import { useOnline } from '@/offline/network';
import { equipmentName, jobStatusLook, relativeTime, sessionStatusLabel } from '@/ui/format';
import { color, Icon, Skeleton, space, Tag, Text } from '@/ui';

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
  const opened = age === 'Just now' || age === 'Yesterday' ? age.toLowerCase() : age;
  const summary = [done ? statusLabel : null, opened && `Opened ${opened}`].filter(Boolean).join(' · ');

  return (
    <List.Item
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[title, unit, statusLabel, progress, opened && `Opened ${opened}`, sync?.label].filter(Boolean).join('. ')}
      title={() => <Text variant="headline">{title}</Text>}
      description={() => (
        <View style={styles.description}>
          {unit ? <Text variant="subhead" tone="secondary">{unit}</Text> : null}
          {progress ? <Text variant="subhead" tone="action">{progress}</Text> : null}
          {summary ? <Text variant="footnote" tone="muted">{summary}</Text> : null}
          {sync ? <Tag {...sync} /> : null}
        </View>
      )}
      right={() => <Icon name="chevron-right" size={20} tint={color.text.muted} />}
      style={styles.row}
      containerStyle={styles.container}
      contentStyle={styles.copy}
      testID={`job-${job.id}`}
    />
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
  row: { paddingVertical: space.lg, paddingRight: 0, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border.subtle },
  container: { marginVertical: 0, alignItems: 'center', gap: space.md },
  copy: { paddingLeft: 0 },
  description: { alignItems: 'flex-start', gap: space.xs, paddingTop: space.xs },
});
