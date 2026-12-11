import { router, useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, ReduceMotion } from 'react-native-reanimated';

import { describeError } from '@/api/errors';
import { useAsset } from '@/features/jobs/queries';
import { Banner, Card, color, EmptyState, Icon, Loading, PressableScale, Screen, SectionHeader, space, Tag, Text } from '@/ui';
import { calendarDate, equipmentName, jobStatusLook, outcomeLook, relativeTime } from '@/ui/format';

function Spec({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <View style={styles.spec}>
      <Text variant="footnote" tone="secondary">
        {label}
      </Text>
      <Text variant="bodyStrong" selectable>
        {value || '—'}
      </Text>
    </View>
  );
}

/** UC17: the unit and everything done to it, newest first. */
export default function AssetScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const asset = useAsset(id);

  if (asset.isPending) {
    return <Loading label="Loading unit" />;
  }
  if (!asset.data) {
    return <EmptyState icon="hvac-off" title="Unit not available" message={asset.error ? describeError(asset.error) : undefined} />;
  }
  const unit = asset.data;
  const callbacks = unit.history.filter((h) => h.outcome === 'callback').length;

  return (
    <>
      <Screen topInset={false} refreshing={asset.isRefetching} onRefresh={() => void asset.refetch()}>
        <View style={styles.head}>
          <View style={styles.icon}>
            <Icon name="hvac" size={32} tint={color.action.primary} />
          </View>
          <View style={styles.flex}>
            {/* The model on its own line, so "AR-48TC" never breaks at its hyphen. */}
            {unit.model_text ? (
              <Text variant="subhead" tone="secondary">
                {unit.manufacturer_text}
              </Text>
            ) : null}
            <Text variant="title1" accessibilityRole="header">
              {unit.model_text || equipmentName(unit)}
            </Text>
            <Text variant="callout" tone="secondary">
              {unit.site_name ?? 'Unknown site'}
            </Text>
          </View>
        </View>
        {unit._offline ? <Banner tone="info" icon="cloud-off-outline">{`Showing the copy saved ${relativeTime(unit._offline.savedAt).toLowerCase()}.`}</Banner> : null}
        {callbacks > 0 ? (
          <Banner tone="unverified" title={`${callbacks} callback${callbacks === 1 ? '' : 's'} on this unit`}>
            Check what was tried before. Repeat faults often share a cause.
          </Banner>
        ) : null}

        <Card style={styles.specs}>
          <Spec label="Serial" value={unit.serial} />
          <Spec label="Refrigerant" value={unit.refrigerant} />
          <Spec label="Voltage" value={unit.voltage} />
          <Spec label="Installed" value={unit.installed_on ? calendarDate(unit.installed_on, { year: 'always' }) : null} />
        </Card>
        <View style={styles.tags}>
          {unit.has_manuals ? <Tag label="Manual on file" tone="verified" icon="book-open-variant" /> : <Tag label="No manual on file" tone="unverified" icon="alert-outline" dashed />}
          {unit.equipment_model ? <Tag label={`${unit.equipment_model.manufacturer} ${unit.equipment_model.family}`} tone="brand" icon="shape-outline" /> : null}
        </View>

        <SectionHeader title={`Service history · ${unit.history.length}`} />
        {unit.history.length === 0 ? (
          <Text variant="callout" tone="secondary">
            No jobs on this unit yet.
          </Text>
        ) : (
          <View style={styles.timeline}>
            {unit.history.map((item, index) => {
              const status = jobStatusLook(item.status);
              const outcome = item.outcome ? outcomeLook(item.outcome) : null;
              return (
                <Animated.View key={item.job_id} entering={FadeInDown.delay(Math.min(index, 6) * 40).duration(240).reduceMotion(ReduceMotion.System)} style={styles.item}>
                  <View style={styles.rail}>
                    <View style={[styles.dot, item.outcome === 'callback' && styles.dotBad, item.outcome === 'held' && styles.dotGood]} />
                    {index < unit.history.length - 1 ? <View style={styles.line} /> : null}
                  </View>
                  <PressableScale
                    depth={0.98}
                    onPress={() => router.push({ pathname: '/job/[id]', params: { id: item.job_id } })}
                    accessibilityRole="button"
                    accessibilityLabel={`${calendarDate(item.opened_at)}. ${item.root_cause ?? item.reported_fault ?? status.label}`}
                    style={styles.itemBody}
                  >
                    <Text variant="footnote" tone="muted">
                      {calendarDate(item.opened_at)}
                    </Text>
                    <Text variant="headline">{item.root_cause ?? item.reported_fault ?? 'No details recorded'}</Text>
                    {item.root_cause && item.reported_fault ? (
                      <Text variant="callout" tone="secondary" numberOfLines={2}>
                        {`Reported: ${item.reported_fault}`}
                      </Text>
                    ) : null}
                    <View style={styles.tags}>
                      <Tag label={status.label} tone={status.tone} />
                      {outcome ? <Tag label={outcome.label} tone={outcome.tone} icon={outcome.icon} /> : null}
                    </View>
                  </PressableScale>
                </Animated.View>
              );
            })}
          </View>
        )}
      </Screen>
    </>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: space.lg, paddingTop: space.xs },
  icon: { width: 64, height: 64, borderRadius: 18, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1, gap: 2 },
  specs: { flexDirection: 'row', flexWrap: 'wrap', rowGap: space.lg },
  spec: { width: '50%', gap: 2, paddingRight: space.md },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  timeline: { gap: 0 },
  item: { flexDirection: 'row', gap: space.md },
  rail: { width: 16, alignItems: 'center' },
  dot: { width: 14, height: 14, borderRadius: 7, backgroundColor: color.border.strong, marginTop: 6 },
  dotBad: { backgroundColor: color.danger.solid },
  dotGood: { backgroundColor: color.verified.text },
  line: { flex: 1, width: 2, backgroundColor: color.border.subtle, marginVertical: 4 },
  itemBody: { flex: 1, gap: space.xs, paddingBottom: space.xl },
});
