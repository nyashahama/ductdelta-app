import { useQuery } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { describeError, recordUnavailable } from '@/api/errors';
import { RecordUnavailable } from '@/features/RecordUnavailable';
import { getFixRecord } from '@/api/endpoints';
import type { FixRecord } from '@/api/schemas';
import { useApi, useSignedIn } from '@/auth/session';
import { lastRepairReading, RepairEvidence } from '@/features/fix/RepairEvidence';
import { ServiceSummary, useServiceSummary } from '@/features/fix/ServiceSummary';
import { RepairDetails } from '@/features/fix/RepairDetails';
import { refForParts } from '@/features/fix/fixRecord';
import { useCanEditFix } from '@/features/fix/useCanEditFix';
import { useAsset } from '@/features/jobs/queries';
import { deriveSession } from '@/features/session/model';
import { responseText } from '@/features/session/StepHistory';
import { useSessionQuery } from '@/features/session/useSessionLive';
import { readVisit } from '@/offline/visitRead';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, Divider, EmptyState, ListRow, Loading, Screen, SectionHeader, space, Tag, Text } from '@/ui';
import { equipmentName, outcomeLook } from '@/ui/format';
import { useWorkTime } from '@/ui/useWorkTime';

function Field({ label, value }: { label: string; value: string }) {
  return (
    <>
      <View style={styles.field}>
        <Text variant="subhead" tone="secondary" style={styles.label}>{label}</Text>
        <Text variant="subhead" selectable style={styles.value}>{value}</Text>
      </View>
      <Divider />
    </>
  );
}

export default function FixRecordScreen() {
  const { calendarDate, relativeTime } = useWorkTime();
  const { id, view, fromHistory } = useLocalSearchParams<{ id: string; view?: 'edit' | 'transcript'; fromHistory?: string }>();
  const api = useApi();
  const { user, tenant } = useSignedIn();
  const { cache } = useData();
  const online = useOnline();
  const handoff = useServiceSummary();
  const record = useQuery({
    queryKey: ['fix-record', id],
    queryFn: ({ client, signal }) =>
      readVisit<FixRecord>(cache, client, ['fix-record', id], () => getFixRecord(api, id, signal), signal),
  });
  const canEdit = useCanEditFix(record.data, user);
  const asset = useAsset(record.data?.asset_id);
  const session = useSessionQuery(record.data?.session_id ?? undefined);

  if (record.isPending) return <Loading label="Loading fix record" />;
  if (!record.data || recordUnavailable(record.error)) {
    return <RecordUnavailable title="Fix record not available" error={record.error} retry={() => void record.refetch()} />;
  }

  const fix = record.data;
  function viewRepair() {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/fix/[id]', params: { id } });
  }

  function returnToVisit() {
    if (fromHistory === 'true') {
      if (router.canGoBack()) router.back();
      else router.replace('/history');
    } else {
      router.dismissTo({ pathname: '/job/[id]', params: { id: fix.job_id } });
    }
  }
  const unit = equipmentName(asset.data);
  const header = asset.data?.model_text || unit || 'Repair report';
  const outcome = outcomeLook(fix.outcome);
  const transcript = !recordUnavailable(session.error) && session.data?.job_id === fix.job_id && session.data.id === fix.session_id
    ? session.data : undefined;
  const diagnosis = transcript && deriveSession(transcript.events, transcript.status);
  const steps = diagnosis?.steps ?? [];
  const evidence = diagnosis && lastRepairReading(diagnosis);
  const sourceCount = new Set(steps.flatMap((step) => step.card.citations.map((source) => `${source.source}:${source.id}`))).size;

  if (view === 'edit') {
    return <RepairDetails fix={fix} siteName={asset.data?.site_name} unitRefrigerant={asset.data?.refrigerant ?? null} onDismiss={viewRepair} />;
  }

  if (view === 'transcript') {
    return (
      <>
        <Stack.Screen options={{ title: header }} />
        <Screen topInset={false} footer={<Button label="View repair" size="large" block onPress={viewRepair} />}>
          <Text variant="kicker" tone="action">{calendarDate(fix.confirmed_at)}</Text>
          <Text variant="display" accessibilityRole="header">Session transcript</Text>
          {session.isPending && fix.session_id ? <Loading label="Loading transcript" /> : null}
          {(!session.isPending || !fix.session_id) && !transcript ? <EmptyState icon="message-text-outline" title="Transcript unavailable" message={session.error ? describeError(session.error) : undefined} /> : null}
          {transcript?._offline ? <Banner tone="info">Showing the saved transcript.</Banner> : null}
          {transcript ? (
            <>
              <ListRow icon="check" title="Repair recorded" subtitle={fix.action} />
              {[...steps].reverse().map((step) => (
                <View key={step.card.seq} style={styles.step}>
                  <View style={styles.stepNumber}><Text variant="footnote" tone="action">{step.card.step_number}</Text></View>
                  <View style={styles.stepText}>
                    <Text variant="bodyStrong">{step.card.title}</Text>
                    <Text variant="callout" tone="secondary">{step.card.instruction}</Text>
                    {step.response ? <Text variant="subhead">{responseText(step.correctedBy ?? step.response, tenant.unit_system)}</Text> : null}
                    {step.correctedBy ? <Text variant="footnote" tone="secondary">{`Earlier answer: ${responseText(step.response, tenant.unit_system)}`}</Text> : null}
                    {step.card.citations.map((citation) => (
                      <Button key={citation.id} icon="book-open-variant" label={citation.label || citation.claim} variant="quiet" onPress={() => {
                        if (citation.source === 'fix_record') {
                          router.push({ pathname: '/fix/[id]', params: { id: citation.id } });
                        } else {
                          router.push({ pathname: '/page/[id]', params: { id: citation.id } });
                        }
                      }} />
                    ))}
                  </View>
                </View>
              ))}
              <ListRow icon="note-text-outline" title="Reported symptom" subtitle={fix.symptom} />
            </>
          ) : null}
        </Screen>
      </>
    );
  }

  return (
    <>
      <ServiceSummary {...handoff} site={asset.data?.site_name} unit={unit} />
      <Stack.Screen options={{ title: header }} />
      <Screen topInset={false} refreshing={record.isRefetching} onRefresh={() => void record.refetch()} footer={
        <>
          <Button label="Copy summary" size="large" block onPress={() => void handoff.copy(fix.fsm_summary)} testID="copy-fsm" />
          <Button label={fromHistory === 'true' ? 'Back to history' : 'Back to job'} variant="quiet" block onPress={returnToVisit} />
        </>
      }>
        <View style={styles.head}>
          <Tag label={outcome.label} tone={fix.outcome === 'callback' ? 'unverified' : outcome.tone} icon={outcome.icon} />
          <Text variant="kicker" tone="action">{calendarDate(fix.confirmed_at)}</Text>
          <Text variant="display" accessibilityRole="header">{fix.root_cause}</Text>
          <Text variant="body" tone="secondary">{fix.symptom}</Text>
        </View>
        {evidence && <RepairEvidence evidence={evidence} notes={fix.notes} />}
        {fix._offline ? <Banner tone="info" icon="cloud-off-outline">{`Showing the copy saved ${relativeTime(fix._offline.savedAt).toLowerCase()}.`}</Banner> : null}
        <View>
          <Field label="Work completed" value={fix.action} />
          {fix.parts_used.length ? <Field label="Parts" value={refForParts(fix.parts_used)} /> : null}
          {fix.fault_codes?.length ? <Field label="Fault codes" value={fix.fault_codes.join(' · ')} /> : null}
          {fix.refrigerant.map((entry, index) => (
            <Field key={`${entry.refrigerant}-${index}`} label={entry.refrigerant} value={`${entry.recovered_lb} lb recovered · ${entry.charged_lb} lb charged`} />
          ))}
          {fix.notes ? <Field label="Service notes" value={fix.notes} /> : null}
        </View>
        {fix.session_id ? (
          <ListRow icon="message-text-outline" title="Session transcript" subtitle={transcript ? `${steps.length + 2} entries · ${sourceCount} ${sourceCount === 1 ? 'source' : 'sources'}` : undefined} onPress={() => router.push({ pathname: '/fix/[id]', params: { id, view: 'transcript' } })} />
        ) : null}
        {online && !fix._offline && canEdit ? <ListRow icon="pencil-outline" title="Edit report" onPress={() => router.push({ pathname: '/fix/[id]', params: { id, view: 'edit' } })} /> : null}
        <SectionHeader title="Service summary" />
        <Text variant="callout" selectable>{fix.fsm_summary}</Text>
      </Screen>
    </>
  );
}

const styles = StyleSheet.create({
  head: { alignItems: 'flex-start', gap: space.md },
  field: { flexDirection: 'row', alignItems: 'baseline', gap: space.lg, minHeight: 54, paddingVertical: space.lg },
  label: { flex: 2 },
  value: { flex: 3, fontFamily: 'Geist-600', textAlign: 'right' },
  step: { flexDirection: 'row', gap: space.md, borderBottomColor: color.border.subtle, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: space.lg },
  stepNumber: { backgroundColor: color.info.bg, borderRadius: 12, width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
  stepText: { flex: 1, gap: space.xs, alignItems: 'flex-start' },
});
