import { useQuery } from '@tanstack/react-query';
import { router, Stack } from 'expo-router';
import { useRef, useState, type ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { describeError } from '@/api/errors';
import { CustomerUpdate } from '@/features/jobs/CustomerUpdate';
import { uuidv7 } from '@/api/ids';
import { FixRecordSchema, type Conclusion, type FixRecord, type FixRecordInput } from '@/api/schemas';
import { useSignedIn } from '@/auth/session';
import { DraftExitSheet } from '@/features/DraftExitSheet';
import { DraftRetry } from '@/features/DraftRetry';
import { RecordUnavailable } from '@/features/RecordUnavailable';
import { VisitIssue } from '@/features/session/VisitNotes';
import { repairConflict } from '@/features/sync/describeMutation';
import { commonText, draftText, jobText, repairText, statusText, syncText } from '@/messages';
import { useOnline } from '@/offline/network';
import { parseBody } from '@/offline/outbox';
import type { MutationOutcome } from '@/offline/sync';
import { useOutboxRows } from '@/offline/useOutbox';
import { Banner, Button, Card, color, Divider, haptics, Icon, IconButton, ListRow, Loading, Screen, shadow, space, Tag, Text } from '@/ui';
import { outcomeLook } from '@/ui/format';
import { useKeyboardOpen } from '@/ui/useKeyboardOpen';

import { ReportUnit } from './ReportUnit';
import { ServiceSummary } from './ServiceSummary';
import { useRepairHandoff } from './useRepairHandoff';
import { useRepairScroll } from './RepairSection';
import { FixRecordForm } from './FixRecordForm';
import { checkVerification, fixLimits, fsmPreview, toFixInput, validateFix, withVerification, type FixErrors, type FixForm, type HandoffContext } from './fixForm';
import { customerRepair, refForParts, serviceSummary } from './fixRecord';
import { useCanEditFix } from './useCanEditFix';
import { FollowUpReading } from './FollowUpReading';
import { encodeRecheck } from './recheck';
import { RepairDraftGate, useRepairDraft, type Restored } from './RepairDraft';
import type { RepairContext } from './repairDraftStore';
import { RepairEvidence, type Evidence } from './RepairEvidence';

type Receipt = Pick<Props, 'unitName' | 'serial' | 'siteName' | 'externalRef' | 'evidence'> & {
  id: string;
  record?: FixRecord;
  form: FixForm;
  summary: string;
};

type Props = HandoffContext & {
  context: RepairContext;
  followUpJobId?: string;
  initial: FixForm;
  suggestedParts?: Conclusion['parts'];
  symptom: 'required' | 'optional' | 'hidden';
  symptomHint?: string;
  siteName?: string | null;
  externalRef?: string | null;
  evidence?: Evidence | null;
  intro?: ReactNode;
  submitLabel: string;
  accepted: boolean;
  onSubmit: (input: FixRecordInput) => Promise<MutationOutcome>;
};

export function CloseOut(props: Props) {
  // A sync response can change the job's unit or session, remounting the form.
  // Keep the receipt and the equipment that was reviewed outside the draft gate.
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  if (receipt) return <FixDone {...receipt} />;
  return (
    <RepairDraftGate context={props.context}>
      {saved => <Report key={JSON.stringify(props.context)} {...props} restored={saved} onDone={setReceipt} />}
    </RepairDraftGate>
  );
}

function Report({ context, followUpJobId, restored, initial, suggestedParts, symptom, symptomHint, unitName, serial, defaultSymptom, siteName, externalRef, evidence: priorReading, intro, submitLabel, accepted, onSubmit, onDone }: Props & { restored: Restored | null; onDone: (value: Receipt) => void }) {
  const evidence = context.technicianStopped ? null : priorReading;
  const { form, after, read, changeForm, changeAfter, status, exit, retry } = useRepairDraft(context, initial, restored);
  const sending = useRef(false);
  const [errors, setErrors] = useState<FixErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const online = useOnline();
  const scroll = useRepairScroll();
  const { width, fontScale } = useWindowDimensions();
  const compact = useKeyboardOpen() && width / fontScale < 300;
  const followUp = followUpJobId ? <Button label={repairText.planFollowUp} variant="secondary"
    disabled={busy || status === 'saving' || status === 'failed'}
    onPress={() => router.push({ pathname: '/job/[id]/follow-up', params: { id: followUpJobId } })} /> : null;

  async function submit() {
    if (sending.current) return;
    const { form, after } = read();
    const verificationError = checkVerification(form, !!evidence && after !== null);
    const { notes } = withVerification(form);
    const report = { ...form, notes: evidence && after !== null
      ? encodeRecheck(notes, evidence.card, evidence.quantity, after) : notes };
    if (report.notes.length > fixLimits.notes) {
      setError(repairText.shortenNotes);
      return;
    }
    const found = validateFix(report, { symptomRequired: symptom === 'required' });
    if (!form.service_result) found.service_result = repairText.chooseResult;
    if (verificationError) found.verification = verificationError;
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setError(null);
      haptics.error();
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const id = uuidv7();
      const outcome = await onSubmit(toFixInput(report, { id, accepted }));
      const record = outcome.state === 'applied' ? FixRecordSchema.safeParse(outcome.body) : null;
      if (outcome.state === 'rejected') haptics.error();
      else haptics.success();
      onDone({
        id, record: record?.success ? record.data : undefined, form: report, summary: fsmPreview(report, { unitName, serial, defaultSymptom }),
        unitName, serial, siteName, externalRef, evidence,
      });
    } catch (e) {
      setError(describeError(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (busy) return <Loading label={repairText.saving} />;

  const guided = symptom === 'hidden';
  // A manual draft begun before diagnosis can override the visit symptom.
  // Keep the override editable even while the technician clears the field.
  const carriedSymptom = guided && !!restored?.form.symptom.trim();
  // Keep the reason for a failed save above the keyboard on narrow phones.
  const saveLabel = online ? (compact && guided ? repairText.closeSave : submitLabel)
    : compact ? repairText.save : repairText.saveOffline;
  function keepOpen() {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/job/[id]', params: { id: context.id } });
  }
  return (
    <>
      <Stack.Screen options={{ title: guided ? commonText.reviewRepair : (siteName ?? commonText.closeJob) }} />
      <Screen scrollProps={scroll.scrollProps}
        topInset={false}
        secondaryAction={!guided ? <Button label={repairText.keepOpen} variant="quiet" block disabled={busy} onPress={keepOpen} /> : null}
        footer={
          <>
            {status === 'failed' && <DraftRetry retry={retry} />}
            {error ? <Banner tone="danger">{error}</Banner> : null}
            {accepted && restored && !form.workReviewed ? <>
              <Banner tone="unverified">{repairText.checkLegacy}</Banner>
              <Button label={repairText.confirmWork} block onPress={() => changeForm({ workReviewed: true })} testID="confirm-work" />
            </> : <Button label={saveLabel} iconRight={guided && !compact ? 'check' : undefined} size="large" block loading={busy} onPress={submit} testID="submit-fix" />}
          </>
        }
      >
        {!guided && (
          <View style={{ gap: space.sm }}>
            <Text variant={width / fontScale < 355 ? 'title1' : 'display'} accessibilityRole="header">{repairText.record}</Text>
            <ReportUnit name={unitName} serial={serial} order={externalRef} />
          </View>
        )}
        {intro}
        {context.technicianStopped && <>
          <Banner tone="danger" title={repairText.guidanceStopped}>{repairText.stoppedReport}</Banner>
          {followUp}
        </>}
        {guided && defaultSymptom && defaultSymptom.trim() !== restored?.form.symptom.trim() ? (
          <VisitIssue text={defaultSymptom} />
        ) : null}
        {status !== 'clean' && status !== 'failed' && <Text variant="footnote" tone="secondary" testID="repair-draft-status">
          {status === 'saving' ? draftText.savingLabel : draftText.savedLabel}
        </Text>}
        {restored?.changedReading && after === null && <Banner tone="unverified">{context.technicianStopped ? repairText.stoppedReading : repairText.newReading}</Banner>}
        {evidence && <FollowUpReading evidence={evidence} after={after} changeAfter={changeAfter} busy={busy} />}
        {!online ? <Banner tone="offline">{repairText.sendLater}</Banner> : null}
        <FixRecordForm suggestedParts={suggestedParts} measured={!!evidence && after !== null} scroll={scroll} form={form} onChange={next => { if (!sending.current) changeForm(next); }} errors={errors}
          followUp={context.technicianStopped ? null : followUp}
          symptom={carriedSymptom ? 'optional' : symptom}
          symptomHint={carriedSymptom ? repairText.diagnosisSymptom : symptomHint} mode={guided ? 'review' : 'repair'} />
      </Screen>
      <DraftExitSheet kind="repair" exit={exit} />
    </>
  );
}

function FixDone({ id, record, form, summary: preview, unitName, serial, siteName, externalRef, evidence }: Receipt) {
  const { user } = useSignedIn();
  const online = useOnline();
  const { data: fix } = useQuery<FixRecord | null>({ queryKey: ['fix-record', id], initialData: record, enabled: false });
  const handoff = useRepairHandoff(fix);
  const { rows, loaded, failed } = useOutboxRows();
  const canEdit = useCanEditFix(fix ?? undefined, user);
  // A refused read clears a previously confirmed report. Do not fall
  // back to its local preview as if the close-out were still in flight.
  if (fix === null) return <>
    <Stack.Screen options={{ title: commonText.repairReport, headerRight: () => null }} />
    <RecordUnavailable title={repairText.unavailable} message="This report is no longer available. Nothing copied." />
  </>;
  const waiting = !fix && rows.find(row => {
    if (!row.path.endsWith('/close')) return false;
    const report = parseBody(row).fix_record;
    return report && typeof report === 'object' && 'id' in report && report.id === id;
  });
  const refused = waiting && waiting.status === 'needs_attention' ? waiting.id : null;
  const conflict = waiting && repairConflict(waiting);
  const summary = fix ? serviceSummary(fix) : preview;
  const { root_cause, action, notes } = fix ?? form;
  const parts = fix ? refForParts(fix.parts_used) : '';
  if (!fix && !loaded && !failed) return <Loading label={repairText.checkingSaved} />;
  const earlier = fix?.current_for_job === false;
  const pendingTitle = refused ? statusText.reportReview : waiting ? syncText.savedOnPhone : repairText.checkStatus;
  const detail = fix ? (fix.outcome === 'pending' ? repairText.outcomePending : outcomeLook(fix.outcome, fix.outcome_source).label)
    : conflict ? repairText.conflict(conflict.reason)
    : refused ? repairText.refused
    : waiting ? repairText.waiting
    : repairText.reviewFirst;
  const canCopy = !!fix || (!!waiting && !refused);

  return (
    <>
      <ServiceSummary {...handoff} site={siteName} unit={unitName} />
      <Stack.Screen options={{ title: fix && !earlier ? repairText.complete : commonText.repairReport, headerRight: () => canCopy ? <IconButton icon="content-copy" label={repairText.copySummary} onPress={() => void handoff.copy(summary)} /> : null }} />
      <Screen topInset={false} scrollLabel={commonText.repairReport} contentStyle={{ backgroundColor: color.bg.surface, flexGrow: 1 }} footer={
        <>
          {handoff.notice ? <Text variant="smallStrong" tone="unverified" accessibilityLiveRegion="polite">{handoff.notice}</Text> : null}
          {earlier ? <Button label={commonText.viewJob} size="large" block
            onPress={() => router.dismissTo({ pathname: '/job/[id]', params: { id: fix.job_id } })} /> : null}
          {canCopy ? <Button label={repairText.copySummary} iconRight="content-copy" variant={earlier ? 'quiet' : 'primary'}
            size="large" block disabled={handoff.checking} onPress={() => void handoff.copy(summary)} testID="copy-fsm" /> :
            <Button label={refused ? syncText.reviewUnsentReport : syncText.viewStatus} size="large" block onPress={() => router.replace(refused
              ? { pathname: '/sync/attention', params: { change: refused } } : '/sync')} />}
          {!earlier ? <Button label={commonText.backJobs} variant="quiet" block onPress={() => router.dismissTo('/(tabs)')} testID="back-to-jobs" /> : null}
        </>
      }>
        <Card tone="canvas" style={styles.receipt} testID="fix-done">
          <View style={styles.row}>
            {earlier ? <Tag label={repairText.earlierVisit} icon="history" />
              : fix ? <Tag label={repairText.closed} tone="verified" icon="check" />
                : <Tag label={pendingTitle} tone={canCopy ? 'dark' : 'danger'} icon={canCopy ? 'clock-outline' : 'alert-circle-outline'} />}
            {externalRef ? <Text variant="kicker" tone="secondary">{jobText.shortOrder(externalRef)}</Text> : null}
          </View>
          <View>
            <Text variant="title1" accessibilityRole="header">{siteName ?? unitName ?? repairText.serviceReport}</Text>
            <ReportUnit name={siteName ? unitName : null} serial={serial} />
          </View>
          {evidence ? <RepairEvidence evidence={evidence} notes={notes} /> : null}
          <View style={styles.details}>
            <Text variant="headline">{root_cause.trim()}</Text>
            <Text variant="callout" tone="secondary">{action.trim()}</Text>
          </View>
          {parts ? (
            <View style={styles.detailsRow}>
              <Icon name="layers-outline" size={18} tint={color.text.secondary} />
              <Text variant="subhead" style={styles.flex}>{parts}</Text>
            </View>
          ) : null}
          <Divider />
          <Text variant="subhead" tone="secondary">{detail}</Text>
        </Card>
        {earlier ? <Banner tone="info">{repairText.checkJob}</Banner> : null}
        {fix?.current_for_job && online ? <CustomerUpdate text={customerRepair(fix)} verify={handoff.verify} /> : null}
        {fix && online && canEdit ? (
          <ListRow
            icon="pencil-outline"
            title={repairText.edit}
            subtitle={!fix.reviewed_at && user.role === 'tech' ? repairText.editWindow : undefined}
            onPress={() => router.push({ pathname: '/fix/[id]', params: { id: fix.id, view: 'edit' } })}
          />
        ) : null}
        {fix ? <Button label={commonText.viewFix} variant="quiet" icon="file-document-outline" onPress={() => router.push({ pathname: '/fix/[id]', params: { id: fix.id } })} /> : null}
        <Text variant="callout" selectable testID="fsm-summary" style={styles.preview}>{summary}</Text>
      </Screen>
    </>
  );
}

const styles = StyleSheet.create({
  receipt: { gap: space.lg, borderRadius: 23, padding: 19, marginTop: space.xs, ...shadow.raised },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: space.sm },
  details: { gap: space.xs },
  detailsRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  flex: { flex: 1 },
  preview: { color: color.text.secondary, paddingHorizontal: space.xs },
});
