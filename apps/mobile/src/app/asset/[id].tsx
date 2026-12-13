import { router, Stack, useCanGoBack, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, Platform, RefreshControl, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { AssetDetail } from '@/api/schemas';
import { RecordUnavailable } from '@/features/RecordUnavailable';
import { recordUnavailable } from '@/api/errors';
import { SiteAddress } from '@/features/assets/SiteAddress';
import { historyTarget, type SavedLinks } from '@/features/assets/historyTarget';
import { PhotoModal, PhotoViewer } from '@/features/capture/PhotoViewer';
import { issuePreview } from '@/features/jobs/day';
import { useAsset, useSavedUnitLinks } from '@/features/jobs/queries';
import { useOnline } from '@/offline/network';
import { localRefPrefix } from '@/offline/outbox';
import { Banner, Button, color, Divider, Icon, IconButton, ListRow, Loading, PressableScale, ScreenFooter, space, Tag, Text } from '@/ui';
import { equipmentName, jobStatusLook, outcomeLook } from '@/ui/format';
import { Photo } from '@/ui/Photo';
import { useWorkTime } from '@/ui/useWorkTime';
import { distinctVisitTimes } from '@/ui/workTime';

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

function HistoryEntry({ item, full, saved, opened }: {
  item: AssetDetail['history'][number]; full: boolean; saved?: SavedLinks | null; opened: string;
}) {
  const status = jobStatusLook(item.status);
  const outcome = item.outcome ? outcomeLook(item.outcome) : null;
  const target = saved === null ? null : historyTarget(item, saved);
  const summaryOnly = !target && full;
  const cause = summaryOnly ? item.root_cause : issuePreview(item.root_cause);
  const title = (summaryOnly ? item.reported_fault : issuePreview(item.reported_fault)) || cause || status.label;
  const reconnect = !target && saved && (item.can_open_job || item.fix_record_id);
  const heading = full ? title : cause || title;
  const detail = [
    full && status.label !== heading && status.label,
    'Opened ' + opened,
    full && cause !== heading && cause,
    reconnect && 'Reconnect for details',
  ].filter(Boolean).join('\n');
  function open() {
    if (target?.kind === 'report') {
      router.push({ pathname: '/fix/[id]', params: { id: target.id, fromUnit: full ? 'history' : 'summary' } });
    } else if (target) {
      router.push({ pathname: '/job/[id]', params: { id: target.id } });
    }
  }
  return (
    <View style={styles.entry}>
      {full && outcome ? <Tag label={outcome.label} tone={item.outcome === 'callback' ? 'unverified' : outcome.tone} icon={outcome.icon} /> : null}
      <ListRow
        icon={item.status === 'closed' ? 'wrench-outline' : 'clipboard-text-outline'}
        title={heading}
        accessibilityLabel={[heading, detail.replaceAll('\n', '. ')].join('. ')}
        subtitle={detail}
        onPress={target ? open : undefined}
      />
    </View>
  );
}

export default function AssetScreen() {
  const { calendarDate, dateTime, relativeTimeInSentence } = useWorkTime();
  const { id, view, fromVisit } = useLocalSearchParams<{ id: string; view?: 'history'; fromVisit?: string }>();
  const canGoBack = useCanGoBack();
  const asset = useAsset(id);
  const online = useOnline();
  const saved = !online || !!asset.data?._offline;
  const [plate, setPlate] = useState<string | null>(null);
  const closePlate = () => setPlate(null);
  const links = useSavedUnitLinks(id, saved);
  const insets = useSafeAreaInsets();
  const full = view === 'history';
  const { width, fontScale } = useWindowDimensions();
  const compact = width / fontScale < 300;
  const entries = asset.data?.history;
  const { history, times } = useMemo(() => {
    const visits = entries ?? [];
    const history = full ? visits : visits.filter(item => item.status === 'closed').slice(0, 2);
    const times = distinctVisitTimes(history.map(item => ({ id: item.job_id, at: item.opened_at })), dateTime);
    return { history, times };
  }, [dateTime, entries, full]);
  if (asset.isPending && !asset.data) return <Loading label="Loading unit" />;
  if (!asset.data || recordUnavailable(asset.error)) {
    return <RecordUnavailable title="Unit not available" error={asset.error} retry={() => void asset.refetch()} />;
  }
  const unit = asset.data;
  const backLabel = full && (!canGoBack || fromVisit !== 'true') ? 'Back to unit'
    : canGoBack ? 'Back to visit' : 'Back to Day';
  const hasPlate = !!unit.nameplate_photo_key && !unit.nameplate_photo_key.startsWith(localRefPrefix);
  const name = unit.model_text || equipmentName(unit) || 'Unit';
  const family = full ? equipmentName(unit) : unit.model_text && unit.manufacturer_text;
  const serviceHistory = () => router.push({ pathname: '/asset/[id]', params: { id, view: 'history' } });
  const header = (
    <View style={[styles.header, compact && styles.tight]}>
      {!full && !hasPlate ? <Photo kind="unit" style={styles.photo} /> : null}
      <View style={styles.heading}>
        {family ? <Text variant="kicker" tone="action">{family}</Text> : null}
        <Text variant={compact ? 'title2' : 'display'} accessibilityRole="header">{full ? 'Service history' : name}</Text>
      </View>
      {unit._offline?.partial ? (
        full && compact ? <Banner tone="offline">Saved visits only</Banner> :
          <Banner tone="offline" title={full ? 'Saved visits' : 'Saved job details'}>Reconnect for full history.</Banner>
      ) : unit._offline ? <Banner tone="info" icon="cloud-off-outline">{`Showing the copy saved ${relativeTimeInSentence(unit._offline.savedAt)}.`}</Banner> : null}
      {saved && links.isError ? (
        <Banner tone="info" title="Couldn’t check saved visits"
          action={<Button label="Try again" variant="secondary" onPress={() => void links.refetch()} />}>
          You can still read the summaries below.
        </Banner>
      ) : null}
      <View>
        {full && unit.installed_on ? <Spec label="Installed" value={calendarDate(unit.installed_on, { year: 'always' })} /> : null}
        <Spec label="Serial" value={unit.serial || 'Not recorded'} />
        {!full ? (
          <>
            {hasPlate ? (
              <View style={styles.plate}>
                {online ? (
                  <Button label="View nameplate" icon="image-outline" variant="secondary" onPress={() => setPlate(unit.id)} />
                ) : <Text tone="secondary" variant="subhead">Reconnect to view the nameplate.</Text>}
              </View>
            ) : null}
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
        tabIndex={Platform.OS === 'web' ? 0 : undefined}
        accessibilityLabel={Platform.OS === 'web' ? (full ? 'Service history' : 'Unit information') : undefined}
        data={history}
        keyExtractor={(item) => item.job_id}
        ListHeaderComponent={header}
        renderItem={({ item }) => <HistoryEntry item={item} full={full} opened={times.get(item.job_id)!}
          saved={saved ? links.data ?? null : undefined} />}
        ItemSeparatorComponent={Divider}
        ListEmptyComponent={<Text variant="callout" tone="secondary">{unit._offline?.partial ? 'No other visits saved on this phone.' : full ? 'No jobs on this unit yet.' : 'No previous repairs for this unit.'}</Text>}
        contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, space.lg) }]}
        refreshControl={(
          <RefreshControl refreshing={asset.isRefetching || (saved && links.isRefetching)}
            onRefresh={() => {
              void asset.refetch();
              if (saved) void links.refetch();
            }} tintColor={color.action.primary} colors={[color.action.primary]} />
        )}
        windowSize={7}
        initialNumToRender={8}
      />
      <ScreenFooter>
        <Button label={backLabel} size="large" block onPress={() => router.canGoBack() ? router.back() : router.replace(full ? { pathname: '/asset/[id]', params: { id } } : '/')} />
      </ScreenFooter>
      {hasPlate && plate === unit.id ? (
        <PhotoModal close={closePlate}>
          <PhotoViewer entry={{ assetId: unit.id }} title="Nameplate" close={closePlate} />
        </PhotoModal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg.canvas },
  content: { paddingHorizontal: 24, paddingTop: space.md, width: '100%', maxWidth: 720, alignSelf: 'center' },
  header: { gap: space.lg, paddingBottom: space.sm },
  heading: { gap: space.sm },
  tight: { gap: space.sm },
  historyHeader: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  historyTitle: { flexGrow: 1 },
  plate: { paddingTop: space.md },
  photo: { width: '100%', height: 152, borderRadius: 20, overflow: 'hidden' },
  spec: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm, minHeight: 53, paddingVertical: space.lg },
  label: { flex: 1 },
  value: { flex: 1.1, fontFamily: 'Geist-600', textAlign: 'right' },
  entry: { alignItems: 'stretch', gap: space.sm, paddingVertical: space.sm },
});
