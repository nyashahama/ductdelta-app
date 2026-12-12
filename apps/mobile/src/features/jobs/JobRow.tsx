import { StyleSheet, useWindowDimensions, View } from 'react-native';

import type { JobDetail } from '@/api/schemas';
import type { Cached } from '@/offline/cache';
import { useOnline } from '@/offline/network';
import { color, Icon, PressableScale, Skeleton, Tag, Text } from '@/ui';
import { Photo } from '@/ui/Photo';
import { jobStatusLook } from '@/ui/format';

import { jobLabel } from './day';
import type { JobListItem } from './queuedJobs';

function useShowTile(search = false) {
  const { width, fontScale } = useWindowDimensions();
  return width / fontScale >= (search ? 360 : 300);
}

export function JobRow({ job, detail, onPress, reference }: { job: JobListItem; detail?: Cached<JobDetail>; onPress: () => void; reference?: string }) {
  const { site, title, subtitle, state: current } = jobLabel(job, detail, useOnline());
  const showTile = useShowTile(!!reference);
  const status = jobStatusLook(job.status);
  const state = current ?? (reference ? status.label : null);
  const tone = job.local === 'rejected' || (job.refusedReport && !job.pending) ? 'danger'
    : job.pending || job.local || job.pendingAsset ? 'dark'
    : state === status.label ? status.tone : 'brand';
  return (
    <PressableScale testID={`job-${job.id}`} onPress={onPress} accessibilityRole="button"
      accessibilityLabel={[title, state, reference, subtitle].filter((s, i, a) => s && a.indexOf(s) === i).join('. ') || title}
      style={styles.row}>
      {showTile && (site ? <Photo kind="site" style={styles.tile} /> :
        <View style={styles.tile}><Icon name="office-building-outline" tint={color.action.primary} /></View>)}
      <View style={styles.copy}>
        <View style={styles.heading}>
          <Text variant="headline" numberOfLines={3} style={styles.title}>{title}</Text>
          {state ? <Tag label={state} multiline tone={tone} /> : null}
        </View>
        {reference ? <Text variant="footnote" tone="secondary">{reference}</Text> : null}
        <Text variant="subhead" tone="secondary" numberOfLines={3}>{subtitle}</Text>
      </View>
      <Icon name="chevron-right" size={18} tint={color.text.muted} />
    </PressableScale>
  );
}

export function JobRowSkeleton() {
  const showTile = useShowTile();
  return (
    <View style={styles.row}>
      {showTile && <Skeleton width={56} height={56} />}
      <View style={styles.copy}><Skeleton width="40%" height={18} /><Skeleton width="78%" height={14} /></View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 14, alignItems: 'center', paddingVertical: 10, minHeight: 77, borderBottomWidth: 1, borderColor: color.bg.sunken },
  heading: { width: '100%', flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 8, rowGap: 3 },
  title: { maxWidth: '100%' },
  tile: { width: 56, height: 56, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: color.action.secondaryBg },
  copy: { flex: 1, gap: 3, alignItems: 'flex-start' },
});
