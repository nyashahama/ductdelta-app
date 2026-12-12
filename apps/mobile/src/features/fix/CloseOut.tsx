import { useQuery } from '@tanstack/react-query';
import { router, Stack } from 'expo-router';
import { useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { describeError } from '@/api/errors';
import { uuidv7 } from '@/api/ids';
import { FixRecordSchema, type FixRecord, type FixRecordInput } from '@/api/schemas';
import { useSignedIn } from '@/auth/session';
import { ReadingSheet } from '@/features/session/ReadingSheet';
import { readingInputText, unitLabel } from '@/features/session/units';
import { useOnline } from '@/offline/network';
import { parseBody } from '@/offline/outbox';
import type { MutationOutcome } from '@/offline/sync';
import { useOutboxRows } from '@/offline/useOutbox';
import { Banner, Button, Card, color, Divider, haptics, Icon, IconButton, Loading, PressableScale, Screen, shadow, space, Tag, Text } from '@/ui';
import { outcomeLook } from '@/ui/format';

import { ServiceSummary, useServiceSummary } from './ServiceSummary';
import { FixRecordForm } from './FixRecordForm';
import { fixLimits, fsmPreview, toFixInput, validateFix, type FixErrors, type FixForm } from './fixForm';
import { refForParts } from './fixRecord';
import { useCanEditFix } from './useCanEditFix';
import { encodeRecheck } from './recheck';
import { RepairDraftGate, useRepairDraft, type Restored } from './RepairDraft';
import type { RepairContext } from './repairDraftStore';
import { RepairEvidence, type Evidence } from './RepairEvidence';

type Receipt = Pick<Props, 'unitName' | 'siteName' | 'externalRef' | 'evidence'> & {
  id: string;
  record?: FixRecord;
  form: FixForm;
  summary: string;
};

type Props = {
  context: RepairContext;
  loadingInitial?: ReactNode;
  initial: FixForm;
  symptom: 'required' | 'optional' | 'hidden';
  symptomHint?: string;
  unitName: string | null;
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
      {saved => !saved && props.loadingInitial ? props.loadingInitial :
        <Report key={JSON.stringify(props.context)} {...props} restored={saved} onDone={setReceipt} />}
    </RepairDraftGate>
  );
}

function Report({ context, restored, initial, symptom, symptomHint, unitName, siteName, externalRef, evidence, intro, submitLabel, accepted, onSubmit, onDone }: Props & { restored: Restored | null; onDone: (value: Receipt) => void }) {
  const { form, after, changeForm, changeAfter, status } = useRepairDraft(context, initial, restored);
  const [rechecking, setRechecking] = useState(false);
  const sending = useRef(false);
  const [errors, setErrors] = useState<FixErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const online = useOnline();

  async function submit() {
    if (sending.current) return;
    const report = evidence && after !== null
      ? { ...form, notes: encodeRecheck(form.notes, evidence.card.seq, evidence.quantity, after) }
      : form;
    if (report.notes.length > fixLimits.notes) {
      setError('Shorten the service notes to leave room for the repair check.');
      return;
    }
    const found = validateFix(report, { symptomRequired: symptom === 'required' });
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
        id, record: record?.success ? record.data : undefined, form: report, summary: fsmPreview(report, unitName),
        unitName, siteName, externalRef, evidence,
      });
    } catch (e) {
      setError(describeError(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (busy) return <Loading label="Saving repair report" />;

  const guided = symptom === 'hidden';
  function keepOpen() {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/job/[id]', params: { id: context.id } });
  }
  return (
    <>
      <Stack.Screen options={{ title: guided ? 'Review repair' : (siteName ?? 'Close job') }} />
      <Screen
        topInset={false}
        footer={
          <>
            {status === 'failed' && <Banner tone="danger">Could not save this draft. Keep the report open and check your phone’s storage.</Banner>}
            {error ? <Banner tone="danger">{error}</Banner> : null}
            <Button label={online ? submitLabel : 'Save on this phone'} iconRight={guided ? 'check' : undefined} size="large" block loading={busy} onPress={submit} testID="submit-fix" />
            {!guided ? <Button label="Keep job open" variant="quiet" block disabled={busy} onPress={keepOpen} /> : null}
          </>
        }
      >
        {!guided ? <Text variant="display" accessibilityRole="header">Record the repair</Text> : null}
        {intro}
        {status !== 'clean' && status !== 'failed' && <Text variant="footnote" tone="secondary" testID="repair-draft-status">
          {status === 'saving' ? 'Saving draft…' : 'Draft saved on this phone'}
        </Text>}
        {restored?.changedReading && after === null && <Banner tone="unverified">The original reading changed. Add a new follow-up reading.</Banner>}
        {evidence && <View style={styles.recheck}>
          <PressableScale accessibilityRole="button" testID="recheck" disabled={busy} style={styles.evidence}
            onPress={() => setRechecking(true)}>
            <Icon name="gauge" size={22} tint={color.action.onSecondary} />
            <View style={styles.flex}>
              <Text variant="headline" style={styles.blue}>{readingInputText(evidence.quantity.value)} {unitLabel(evidence.quantity.unit)} before repair</Text>
              <Text variant="footnote" style={styles.blue}>
                {after === null ? 'Add a follow-up reading' : readingInputText(after) + ' ' + unitLabel(evidence.quantity.unit) + ' after repair'}
              </Text>
            </View>
            <Icon name="chevron-right" size={18} tint={color.action.onSecondary} />
          </PressableScale>
          {after !== null && <Button variant="quiet" label="Remove follow-up reading" disabled={busy} onPress={() => changeAfter(null)} />}
          {rechecking && <ReadingSheet visible card={evidence.card} title="After repair"
            context={evidence.card.title} fixedUnit={evidence.quantity.unit}
            initial={after !== null ? { unit: evidence.quantity.unit, value: after } : null}
            onClose={() => setRechecking(false)}
            onSubmit={(quantity) => { changeAfter(quantity.value); setRechecking(false); }} />}
        </View>}
        {!online ? <Banner tone="offline">The report will send when you’re back online.</Banner> : null}
        <FixRecordForm form={form} onChange={next => { if (!sending.current) changeForm(next); }} errors={errors} symptom={symptom} symptomHint={symptomHint} mode={guided ? 'review' : 'repair'} />
      </Screen>
    </>
  );
}

function FixDone({ id, record, form, summary: preview, unitName, siteName, externalRef, evidence }: Receipt) {
  const handoff = useServiceSummary();
  const { user } = useSignedIn();
  const online = useOnline();
  const { data: fix } = useQuery<FixRecord>({ queryKey: ['fix-record', id], initialData: record, enabled: false });
  const { rows, loaded, failed } = useOutboxRows();
  const canEdit = useCanEditFix(fix, user);
  const waiting = !fix && rows.find(row => {
    if (!row.path.endsWith('/close')) return false;
    const report = parseBody(row).fix_record;
    return report && typeof report === 'object' && 'id' in report && report.id === id;
  });
  const refused = waiting && waiting.status === 'needs_attention' ? waiting.id : null;
  const summary = fix?.fsm_summary ?? preview;
  const { root_cause, action, notes } = fix ?? form;
  const parts = fix ? refForParts(fix.parts_used) : '';
  if (!fix && !loaded && !failed) return <Loading label="Checking saved report" />;
  const title = fix ? 'Job closed' : refused ? 'Report needs review' : waiting ? 'Saved on this phone' : 'Check report status';
  const detail = fix ? (fix.outcome === 'pending' ? 'Outcome pending review' : outcomeLook(fix.outcome).label)
    : refused ? 'The server couldn’t accept this report. Review it before recording the repair again.'
    : waiting ? 'Waiting for the server to confirm this report.'
    : 'Check saved changes and the job before recording the repair again.';
  const canCopy = !!fix || (!!waiting && !refused);

  return (
    <>
      <ServiceSummary {...handoff} site={siteName} unit={unitName} />
      <Stack.Screen options={{ title: fix ? 'Visit complete' : 'Repair report', headerRight: () => canCopy ? <IconButton icon="content-copy" label="Copy service summary" onPress={() => void handoff.copy(summary)} /> : null }} />
      <Screen topInset={false} contentStyle={{ backgroundColor: color.bg.surface, flexGrow: 1 }} footer={
        <>
          {canCopy ? <Button label="Copy service summary" iconRight="content-copy" size="large" block onPress={() => void handoff.copy(summary)} testID="copy-fsm" /> :
            <Button label={refused ? 'Review unsent report' : 'View sync status'} size="large" block onPress={() => router.replace(refused
              ? { pathname: '/sync/attention', params: { change: refused } } : '/sync')} />}
          <Button label="Back to jobs" variant="quiet" block onPress={() => router.dismissTo('/(tabs)')} testID="back-to-jobs" />
        </>
      }>
        <Card tone="canvas" style={styles.receipt} testID="fix-done">
          <View style={styles.row}>
            <Tag label={title} tone={fix ? 'verified' : canCopy ? 'dark' : 'danger'} icon={fix ? 'check' : canCopy ? 'clock-outline' : 'alert-circle-outline'} />
            {externalRef ? <Text variant="kicker" tone="secondary">{`WO   /   ${externalRef}`}</Text> : null}
          </View>
          <View>
            <Text variant="title1" accessibilityRole="header">{siteName ?? unitName ?? 'Service report'}</Text>
            {siteName && unitName ? <Text variant="subhead" tone="secondary">{unitName}</Text> : null}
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
        {fix && online && canEdit ? (
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel="Edit report"
            onPress={() => router.push({ pathname: '/fix/[id]', params: { id: fix.id, view: 'edit' } })}
            style={styles.edit}
          >
            <Icon name="pencil-outline" tint={color.action.primary} size={19} />
            <Text variant="subhead" tone="action" style={styles.flex}>Edit report</Text>
            {!fix.reviewed_at && user.role === 'tech' ? <Text variant="footnote" tone="secondary">24h or until reviewed</Text> : null}
          </PressableScale>
        ) : null}
        {fix ? <Button label="View fix record" variant="quiet" icon="file-document-outline" onPress={() => router.push({ pathname: '/fix/[id]', params: { id: fix.id } })} /> : null}
        <Text variant="callout" selectable testID="fsm-summary" style={styles.preview}>{summary}</Text>
      </Screen>
    </>
  );
}

const styles = StyleSheet.create({
  recheck: { gap: 4 },
  blue: { color: color.action.onSecondary },
  evidence: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, backgroundColor: color.action.secondaryBg, borderRadius: 15, minHeight: 65 },
  receipt: { gap: space.lg, borderRadius: 23, padding: 19, marginTop: space.xs, ...shadow.raised },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: space.sm },
  edit: { flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: space.sm, paddingHorizontal: space.xs },
  details: { gap: space.xs },
  detailsRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  flex: { flex: 1 },
  preview: { color: color.text.secondary, paddingHorizontal: space.xs },
});
