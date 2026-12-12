import { router, Stack, useLocalSearchParams } from 'expo-router';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { AssetDetail } from '@/api/schemas';
import { RecordUnavailable } from '@/features/RecordUnavailable';
import { recordUnavailable } from '@/api/errors';
import { SiteAddress } from '@/features/assets/SiteAddress';
import { issuePreview } from '@/features/jobs/day';
import { useAsset } from '@/features/jobs/queries';
import { Banner, Button, color, Divider, Icon, IconButton, ListRow, Loading, PressableScale, ScreenFooter, space, Tag, Text } from '@/ui';
import { equipmentName, jobStatusLook, outcomeLook } from '@/ui/format';
import { Photo } from '@/ui/Photo';
import { useWorkTime } from '@/ui/useWorkTime';

function Spec({ label, value, onPress }: { label: string; value: string; onPress?: () => void }) {
  const fields = (
    <>
      <Text variant="subhead" tone="secondary" style={styles.label}>{label}</Text>
      <Text variant="subhead" style={styles.value} selectable={!onPress}>{value}</Text>
      {onPress ? <Icon name="chevron-right" size={18} tint={color.text.secondary} /> : null}
    </>
  );
  return (
    <>
      {onPress ? (
        <PressableScale style={styles.spec} onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>{fields}</PressableScale>
      ) : (
        <View style={styles.spec}>{fields}</View>
      )}
      <Divider />
    </>
  );
}

function HistoryEntry({ item, full }: { item: AssetDetail['history'][number]; full: boolean }) {
  const { calendarDate } = useWorkTime();
  const status = jobStatusLook(item.status);
  const outcome = item.outcome ? outcomeLook(item.outcome) : null;
  const date = calendarDate(item.opened_at);
  const cause = issuePreview(item.root_cause);
  const title = issuePreview(item.reported_fault) || cause || status.label;
  return (
    <View style={styles.entry}>
      {full && outcome ? <Tag label={outcome.label} tone={item.outcome === 'callback' ? 'unverified' : outcome.tone} icon={outcome.icon} /> : null}
      <ListRow
        icon={item.status === 'closed' ? 'wrench-outline' : 'clipboard-text-outline'}
        title={full ? `${date} · ${title}` : cause || title}
        subtitle={full && cause && cause !== title ? cause : full ? undefined : date}
        onPress={() => router.push({ pathname: '/job/[id]', params: { id: item.job_id, ...(full ? { fromHistory: 'true' } : {}) } })}
      />
    </View>
  );
}

export default function AssetScreen() {
  const { calendarDate, relativeTime } = useWorkTime();
  const { id, view } = useLocalSearchParams<{ id: string; view?: 'history' }>();
  const asset = useAsset(id);
  const insets = useSafeAreaInsets();
  if (asset.isPending) return <Loading label="Loading unit" />;
  if (!asset.data || recordUnavailable(asset.error)) {
    return <RecordUnavailable title="Unit not available" error={asset.error} retry={() => void asset.refetch()} />;
  }
  const unit = asset.data;
  const full = view === 'history';
  const history = full ? unit.history : unit.history.filter((item) => item.status === 'closed').slice(0, 2);
  const name = unit.model_text || equipmentName(unit) || 'Unit';
  const family = [unit.manufacturer_text, unit.model_text].filter(Boolean).join('   /   ');
  const serviceHistory = () => router.push({ pathname: '/asset/[id]', params: { id, view: 'history' } });
  const header = (
    <View style={styles.header}>
      {!full ? <Photo kind="unit" style={styles.photo} /> : null}
      <View style={styles.heading}>
        <Text variant="kicker" tone="action">{family}</Text>
        <Text variant="display" accessibilityRole="header">{full ? 'Service history' : name}</Text>
      </View>
      {unit._offline?.partial ? <Banner tone="offline" title="Saved job details">
        Only visits saved on this phone are shown. Reconnect for the full service history.
      </Banner> : unit._offline ? <Banner tone="info" icon="cloud-off-outline">{`Showing the copy saved ${relativeTime(unit._offline.savedAt).toLowerCase()}.`}</Banner> : null}
      <View>
        {full && unit.installed_on ? <Spec label="Installed" value={calendarDate(unit.installed_on, { year: 'always' })} /> : null}
        <Spec label="Serial" value={unit.serial || 'Not recorded'} />
        {!full ? (
          <>
            {unit.site_name ? <Spec label="Location" value={unit.site_name} /> : null}
            <SiteAddress address={unit.site_address} />
            {unit.refrigerant ? <Spec label="Refrigerant" value={unit.refrigerant} /> : null}
            {unit.voltage ? <Spec label="Power supply" value={unit.voltage} /> : null}
            <Spec label="Service manual" value={unit.has_manuals ? 'On file' : 'Unavailable'} onPress={unit.has_manuals ? () => router.push({ pathname: '/manual/[id]', params: { id: unit.id } }) : undefined} />
          </>
        ) : null}
      </View>
      {!full ? (
        <View style={styles.historyHeader}>
          <Text variant="title3" accessibilityRole="header" style={styles.historyTitle}>Previous repairs</Text>
          <Button label="Service history" variant="quiet" onPress={serviceHistory} />
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={styles.root}>
      <Stack.Screen options={{
        title: full ? name : 'Equipment',
        headerRight: full ? undefined : () => <IconButton icon="history" label="Service history" onPress={serviceHistory} />,
      }} />
      <FlatList
        data={history}
        keyExtractor={(item) => item.job_id}
        ListHeaderComponent={header}
        renderItem={({ item }) => <HistoryEntry item={item} full={full} />}
        ItemSeparatorComponent={Divider}
        ListEmptyComponent={<Text variant="callout" tone="secondary">{unit._offline?.partial ? 'No other visits saved on this phone.' : full ? 'No jobs on this unit yet.' : 'No previous repairs for this unit.'}</Text>}
        contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, space.lg) }]}
        refreshControl={<RefreshControl refreshing={asset.isRefetching} onRefresh={() => void asset.refetch()} tintColor={color.action.primary} colors={[color.action.primary]} />}
        windowSize={7}
        initialNumToRender={8}
      />
      <ScreenFooter>
        <Button label={full ? 'Back to unit' : 'Back to visit'} size="large" block onPress={() => router.canGoBack() ? router.back() : router.replace(full ? { pathname: '/asset/[id]', params: { id } } : '/')} />
      </ScreenFooter>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas },
  content: { paddingHorizontal: 24, paddingTop: space.md, width: '100%', maxWidth: 720, alignSelf: 'center' },
  header: { gap: space.lg, paddingBottom: space.sm },
  heading: { gap: space.sm },
  historyHeader: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  historyTitle: { flexGrow: 1 },
  photo: { width: '100%', height: 152, borderRadius: 20, overflow: 'hidden' },
  spec: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm, minHeight: 53, paddingVertical: space.lg },
  label: { flex: 1 },
  value: { flex: 1.1, fontFamily: 'Geist-600', textAlign: 'right' },
  entry: { alignItems: 'stretch', gap: space.sm, paddingVertical: space.sm },
});
