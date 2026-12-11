import { useQuery } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { describeError } from '@/api/errors';
import { getFixRecord } from '@/api/endpoints';
import type { FixRecord } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { useAsset } from '@/features/jobs/queries';
import { cachedRead } from '@/offline/cache';
import { useData } from '@/offline/DataProvider';
import { Banner, Button, Card, color, EmptyState, haptics, Icon, ListRow, Loading, radius, Screen, SectionHeader, space, Tag, Text, useToast } from '@/ui';
import { dateTime, equipmentName, outcomeLook, relativeTime } from '@/ui/format';

function Field({ label, children }: { label: string; children: string }) {
  return (
    <View style={styles.field}>
      <Text variant="kicker" tone="secondary">
        {label}
      </Text>
      <Text variant="body">{children}</Text>
    </View>
  );
}

export default function FixRecordScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { cache } = useData();
  const toast = useToast();
  const record = useQuery({
    queryKey: ['fix-record', id],
    queryFn: () =>
      cachedRead<FixRecord>(
        () => getFixRecord(api, id),
        () => cache.getDoc<FixRecord>(`fix:${id}`),
        (fix) => cache.putDoc(`fix:${id}`, fix),
      ),
  });
  const asset = useAsset(record.data?.asset_id);

  if (record.isPending) {
    return <Loading label="Loading fix record" />;
  }
  if (!record.data) {
    return <EmptyState icon="file-alert-outline" title="Fix record not available" message={record.error ? describeError(record.error) : undefined} />;
  }
  const fix = record.data;
  const outcome = outcomeLook(fix.outcome);
  const unit = equipmentName(asset.data);

  async function copy() {
    await Clipboard.setStringAsync(fix.fsm_summary);
    haptics.success();
    toast('Copied. Paste it into the job notes.');
  }

  return (
    <Screen topInset={false} refreshing={record.isRefetching} onRefresh={() => void record.refetch()} footer={<Button label="Copy for FSM" icon="content-copy" size="large" block onPress={() => void copy()} testID="copy-fsm" />}>
      <View style={styles.head}>
        <View style={styles.tags}>
          <Tag label={outcome.label} tone={outcome.tone} icon={outcome.icon} />
          {fix.accepted_brain_conclusion ? <Tag label="Matched DuctDelta’s conclusion" tone="brand" icon="creation" /> : null}
          {fix.reviewed_at ? <Tag label="Reviewed" tone="verified" icon="check-decagram" /> : null}
        </View>
        <Text variant="title1">{fix.root_cause}</Text>
        <Text variant="footnote" tone="muted">
          {`Recorded ${dateTime(fix.confirmed_at)}`}
        </Text>
      </View>
      {fix._offline ? <Banner tone="info" icon="cloud-off-outline">{`Showing the copy saved ${relativeTime(fix._offline.savedAt).toLowerCase()}.`}</Banner> : null}

      {unit ? (
        <ListRow icon="hvac" title={unit} subtitle={asset.data?.site_name ?? 'Service history'} onPress={() => router.push({ pathname: '/asset/[id]', params: { id: fix.asset_id } })} />
      ) : null}

      <Card style={styles.card}>
        <Field label="Symptom">{fix.symptom}</Field>
        <Field label="Cause">{fix.root_cause}</Field>
        <Field label="Action">{fix.action}</Field>
        {fix.notes ? <Field label="Notes">{fix.notes}</Field> : null}
      </Card>

      {fix.fault_codes && fix.fault_codes.length > 0 ? (
        <>
          <SectionHeader title="Fault codes" />
          <View style={styles.tags}>
            {fix.fault_codes.map((code) => (
              <Tag key={code} label={code} tone="dark" />
            ))}
          </View>
        </>
      ) : null}

      {fix.parts_used.length > 0 ? (
        <>
          <SectionHeader title="Parts used" />
          {fix.parts_used.map((part) => (
            <View key={part.part_number} style={styles.row}>
              <Icon name="package-variant-closed" size={22} tint={color.text.secondary} />
              <View style={styles.flex}>
                <Text variant="bodyStrong">{part.part_number}</Text>
                {part.description ? (
                  <Text variant="footnote" tone="secondary">
                    {part.description}
                  </Text>
                ) : null}
              </View>
              <Text variant="bodyStrong" tone="secondary">{`×${part.quantity}`}</Text>
            </View>
          ))}
        </>
      ) : null}

      {fix.refrigerant.length > 0 ? (
        <>
          <SectionHeader title="Refrigerant" />
          {fix.refrigerant.map((entry, index) => (
            <View key={`${entry.refrigerant}-${index}`} style={styles.row}>
              <Icon name="snowflake" size={22} tint={color.text.secondary} />
              <Text variant="bodyStrong" style={styles.flex}>
                {entry.refrigerant}
              </Text>
              <Text variant="callout" tone="secondary">{`${entry.recovered_lb} lb recovered · ${entry.charged_lb} lb charged`}</Text>
            </View>
          ))}
        </>
      ) : null}

      <SectionHeader title="FSM summary" />
      <View style={styles.summary}>
        <Text variant="callout" selectable>
          {fix.fsm_summary}
        </Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  head: { gap: space.sm, paddingTop: space.xs },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  card: { gap: space.lg },
  field: { gap: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 48 },
  flex: { flex: 1, gap: 2 },
  summary: { backgroundColor: color.bg.surface, borderRadius: radius.card, padding: space.lg },
});
