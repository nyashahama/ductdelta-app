import { router, Stack, useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { describeError, isOffline, recordUnavailable } from '@/api/errors';
import { CustomerUpdate } from '@/features/jobs/CustomerUpdate';
import { customerRepair, serviceSummary } from '@/features/fix/fixRecord';
import { RecordUnavailable } from '@/features/RecordUnavailable';
import { useSignedIn } from '@/auth/session';
import { lastRepairReading, RepairEvidence } from '@/features/fix/RepairEvidence';
import { ServiceSummary } from '@/features/fix/ServiceSummary';
import { useRepairHandoff } from '@/features/fix/useRepairHandoff';
import { ReportUnit } from '@/features/fix/ReportUnit';
import { ReportVisitLogs } from '@/features/fix/ReportVisitLogs';
import { RepairDetails } from '@/features/fix/RepairDetails';
import { splitRecheck } from '@/features/fix/recheck';
import { RepairFields } from '@/features/fix/RepairFields';
import { useFixRecord } from '@/features/fix/useFixRecord';
import { useCanEditFix } from '@/features/fix/useCanEditFix';
import { useAsset } from '@/features/jobs/queries';
import { deriveSession } from '@/features/session/model';
import { responseText } from '@/features/session/StepHistory';
import { visitEvidence } from '@/features/session/visitEvidence';
import { VisitNotes } from '@/features/session/VisitNotes';
import { VisitGallery, VisitPhoto } from '@/features/session/VisitPhoto';
import { useSessionQuery } from '@/features/session/useSessionLive';
import { commonText, repairText } from '@/messages';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, EmptyState, ListRow, Loading, Screen, SectionHeader, space, Tag, Text } from '@/ui';
import { equipmentName, outcomeLook } from '@/ui/format';
import { useWorkTime } from '@/ui/useWorkTime';

export default function FixRecordScreen() {
  const { calendarDate, relativeTimeInSentence } = useWorkTime();
  const { id, view, fromHistory, fromUnit, fromReport, earlierJob, earlierUnit } = useLocalSearchParams<{
    id: string; view?: 'edit' | 'transcript'; fromHistory?: string; fromUnit?: 'summary' | 'history';
    fromReport?: string; earlierJob?: string; earlierUnit?: string;
  }>();
  const { user, tenant } = useSignedIn();
  const online = useOnline();
  const record = useFixRecord(id);
  const earlierLink = !!(earlierJob || earlierUnit);
  const data = record.data;
  const mismatch = data && (data.id !== id ||
    (earlierLink && (data.job_id !== earlierJob || data.asset_id !== earlierUnit)));
  const fix = mismatch || recordUnavailable(record.error) ? undefined : data;
  const handoff = useRepairHandoff(fix);
  const canEdit = useCanEditFix(fix, user);
  const asset = useAsset(fix?.asset_id);
  const session = useSessionQuery(fix?.session_id ?? undefined);

  if (record.isPending && (!fix || view === 'edit')) return <Loading label={repairText.loadingFix} />;
  if (!fix) {
    return (
      <>
        <Stack.Screen options={{ title: commonText.fixRecord }} />
        <RecordUnavailable title={repairText.unavailable} error={record.error}
          message={mismatch ? repairText.reportMismatch : undefined} retry={() => void record.refetch()} />
      </>
    );
  }
  // A cached report can predate the reopening that retired it.
  const earlier = earlierLink || fix.current_for_job === false;
  const backToReport = fromReport === 'true' && router.canGoBack();
  function viewRepair() {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/fix/[id]', params: { id } });
  }

  const returnToVisit = () => {
    if (backToReport) {
      router.back();
    } else if (fromUnit) {
      if (router.canGoBack()) router.back();
      else router.replace({ pathname: '/asset/[id]', params: { id: fix.asset_id, view: fromUnit } });
    } else if (fromHistory === 'true') {
      if (router.canGoBack()) router.back();
      else router.replace('/history');
    } else {
      router.dismissTo({ pathname: '/job/[id]', params: { id: fix.job_id } });
    }
  };
  const equipment = !recordUnavailable(asset.error) && asset.data?.id === fix.asset_id ? asset.data : undefined;
  const unit = equipmentName(equipment);
  const header = equipment?.model_text || unit || commonText.repairReport;
  const identification = <ReportUnit name={equipment?.site_name} serial={equipment?.serial} />;
  const outcome = outcomeLook(fix.outcome, fix.outcome_source);
  const refused = recordUnavailable(session.error);
  const transcript = !refused && session.data?.job_id === fix.job_id && session.data.id === fix.session_id
    ? session.data : undefined;
  const retryTranscript = !refused && session.error && online ? () => void session.refetch() : undefined;
  const transcriptError = isOffline(session.error)
    ? repairText.transcriptOffline : session.error ? describeError(session.error) : undefined;
  const diagnosis = transcript && deriveSession(transcript.events, transcript.status);
  const steps = diagnosis?.steps ?? [];
  const entries = transcript && diagnosis ? visitEvidence(transcript.events, diagnosis) : [];
  const evidence = diagnosis && lastRepairReading(diagnosis);
  const notes = evidence ? splitRecheck(fix.notes, evidence.card, evidence.quantity).notes : fix.notes;
  const sourceCount = new Set(steps.flatMap((step) => step.card.citations.map((source) => `${source.source}:${source.id}`))).size;

  if (view === 'edit' && !record.opening) {
    if (fix.session_id && session.isPending) return <Loading label={repairText.loadingReadings} />;
    return <RepairDetails key={id} fix={fix} evidence={evidence} siteName={equipment?.site_name}
      unit={unit} serial={equipment?.serial} unitRefrigerant={equipment?.refrigerant ?? null} onDismiss={viewRepair} />;
  }

  if (view === 'transcript') {
    return (
      <>
        <Stack.Screen options={{ title: header }} />
        <Screen topInset={false} scrollLabel={repairText.transcript} footer={<Button label={repairText.viewRepair} size="large" block onPress={viewRepair} />}>
          <Text variant="kicker" tone="action">{calendarDate(fix.confirmed_at)}</Text>
          {fix.reviewed_at ? <Text variant="footnote" tone="secondary">{repairText.leadReviewed} · {calendarDate(fix.reviewed_at)}</Text> : null}
          <Text variant="display" accessibilityRole="header">{repairText.transcript}</Text>
          {identification}
          {!transcript && session.isPending && fix.session_id ? <Loading label={repairText.loadingTranscript} /> : null}
          {(!session.isPending || !fix.session_id) && !transcript ? (
            <EmptyState icon="message-text-outline" title={repairText.transcriptUnavailable} message={transcriptError}
              actionLabel={repairText.retryTranscript} onAction={retryTranscript} />
          ) : null}
          {transcript?._offline ? <Banner tone="info">{repairText.savedTranscript}</Banner> : null}
          {transcript ? (
            <VisitGallery key={transcript.id} sessionId={transcript.id}>
              <ListRow icon="check" title={repairText.recorded} subtitle={fix.action} />
              {[...steps].reverse().map((step) => (
                <View key={step.card.seq} style={styles.step}>
                  <View style={styles.stepNumber}><Text variant="footnote" tone="action">{step.card.step_number}</Text></View>
                  <View style={styles.stepText}>
                    <Text variant="bodyStrong">{step.card.title}</Text>
                    <Text variant="callout" tone="secondary">{step.card.instruction}</Text>
                    {step.response?.kind === 'photo' ? (
                      <VisitPhoto eventId={step.response.eventId} kind="step" />
                    ) : step.response ? <Text variant="subhead">{responseText(step.correctedBy ?? step.response, tenant.unit_system)}</Text> : null}
                    {step.earlier.length > 0 ? (
                      <Text variant="footnote" tone="secondary" selectable>
                        {repairText.earlierAnswers(step.earlier.map(answer => responseText(answer, tenant.unit_system)))}
                      </Text>
                    ) : null}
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
              <VisitNotes entries={entries} />
              <ListRow icon="note-text-outline" title={commonText.reportedSymptom} subtitle={fix.symptom} />
            </VisitGallery>
          ) : null}
        </Screen>
      </>
    );
  }

  const summary = serviceSummary(fix);
  let backLabel: string = commonText.backToJob;
  if (backToReport) backLabel = repairText.backToReport;
  else if (fromUnit === 'summary') backLabel = commonText.backToUnit;
  else if (fromUnit === 'history' || fromHistory === 'true') backLabel = commonText.backToHistory;
  return (
    <>
      <ServiceSummary {...handoff} site={equipment?.site_name} unit={unit} />
      <Stack.Screen options={{ title: header }} />
      <Screen topInset={false} scrollLabel={commonText.repairReport} onRefresh={() => record.refetch()} footer={
        <>
          {handoff.notice ? <Text variant="smallStrong" tone="unverified" accessibilityLiveRegion="polite">{handoff.notice}</Text> : null}
          <Button label={repairText.copySummary} iconRight="content-copy" size="large" block disabled={handoff.checking} onPress={() => void handoff.copy(summary)} testID="copy-fsm" />
          <Button label={backLabel} variant="quiet" block onPress={returnToVisit} />
        </>
      }>
        {fix._offline ? <Banner tone="info" icon="cloud-off-outline">{commonText.showSaved(relativeTimeInSentence(fix._offline.savedAt))}</Banner> : null}
        {earlier ? <Banner tone="info" title={repairText.earlierVisit}>{repairText.checkJob}</Banner> : null}
        <View style={styles.head}>
          <Tag label={outcome.label} tone={fix.outcome === 'callback' ? 'unverified' : outcome.tone} icon={outcome.icon} />
          <Text variant="kicker" tone="action">{calendarDate(fix.confirmed_at)}</Text>
          {identification}
          <Text variant="display" accessibilityRole="header">{fix.root_cause}</Text>
          <Text variant="body" tone="secondary">{fix.symptom}</Text>
        </View>
        {fix.team_note ? <Banner tone="info" title={repairText.teamNote}>{fix.team_note}</Banner> : null}
        {evidence && <RepairEvidence evidence={evidence} notes={fix.notes} />}
        <RepairFields fix={{ ...fix, notes }} />
        {transcript ? (
          <ListRow icon="message-text-outline" title={repairText.transcript}
            subtitle={repairText.transcriptCounts(steps.length + entries.length + 2, sourceCount)}
            onPress={() => router.push({ pathname: '/fix/[id]', params: { id, view: 'transcript' } })} />
        ) : fix.session_id && !refused && transcriptError ? (
          <Banner tone="info" title={repairText.transcriptUnavailable}
            action={retryTranscript && <Button label={repairText.retryTranscript} variant="secondary" loading={session.isFetching} onPress={retryTranscript} />}>
            {transcriptError}
          </Banner>
        ) : null}
        {!recordUnavailable(asset.error) ? (
          <ReportVisitLogs report={fix} userId={user.id}
            permitted={equipment?.history.find(item => item.job_id === fix.job_id)?.can_open_job} />
        ) : null}
        {online && !record.isFetching && !record.isRefetchError && !fix._offline && canEdit ? <ListRow icon="pencil-outline" title={repairText.edit} onPress={() => router.push({ pathname: '/fix/[id]', params: { id, view: 'edit' } })} /> : null}
        {!earlier && handoff.showCustomer && !record.isFetching && !record.isRefetchError && !fix._offline ? (
          <CustomerUpdate key={fix.version} text={customerRepair(fix)} verify={handoff.verify} guard={handoff} />
        ) : null}
        <SectionHeader title={repairText.serviceSummary} />
        <Text variant="callout" selectable>{summary}</Text>
      </Screen>
    </>
  );
}

const styles = StyleSheet.create({
  head: { alignItems: 'flex-start', gap: space.md },
  step: { flexDirection: 'row', gap: space.md, borderBottomColor: color.border.subtle, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: space.lg },
  stepNumber: { backgroundColor: color.info.bg, borderRadius: 12, width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
  stepText: { flex: 1, gap: space.xs, alignItems: 'flex-start' },
});
