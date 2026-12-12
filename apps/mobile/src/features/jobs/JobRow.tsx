import { StyleSheet, View } from 'react-native';

import type { JobDetail } from '@/api/schemas';
import type { Cached } from '@/offline/cache';
import { color, Icon, PressableScale, Skeleton, Tag, Text } from '@/ui';
import { Photo } from '@/ui/Photo';

import { jobLabel } from './day';
import type { JobListItem } from './queries';

export function JobRow({ job, detail, onPress }: { job: JobListItem; detail?: Cached<JobDetail>; onPress: () => void }) {
  const { site, title, subtitle, state } = jobLabel(job, detail);
  return (
    <PressableScale testID={`job-${job.id}`} onPress={onPress} accessibilityRole="button"
      accessibilityLabel={[title, subtitle, state].filter((s, i, a) => s && a.indexOf(s) === i).join('. ') || title}
      style={styles.row}>
      {site ? <Photo kind="site" style={styles.tile} /> : <View style={styles.tile}><Icon name="office-building-outline" tint={color.action.primary} /></View>}
      <View style={styles.copy}>
        <Text variant="headline">{title}</Text>
        <Text variant="subhead" tone="secondary">{subtitle}</Text>
        {state ? <Tag label={state} tone={job.local === 'rejected' ? 'danger' : job.pending || job.local || job.pendingAsset ? 'dark' : 'brand'} /> : null}
      </View>
      <Icon name="chevron-right" size={18} tint={color.text.muted} />
    </PressableScale>
  );
}

export function JobRowSkeleton() {
  return (
    <View style={styles.row}>
      <Skeleton width={56} height={56} />
      <View style={styles.copy}><Skeleton width="40%" height={18} /><Skeleton width="78%" height={14} /></View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 14, alignItems: 'center', paddingVertical: 10, minHeight: 77, borderBottomWidth: 1, borderColor: color.bg.sunken },
  tile: { width: 56, height: 56, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: color.action.secondaryBg },
  copy: { flex: 1, gap: 3, alignItems: 'flex-start' },
});
