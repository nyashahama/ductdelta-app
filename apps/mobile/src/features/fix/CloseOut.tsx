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
import type { MutationOutcome } from '@/offline/sync';
import { Banner, Button, Card, color, Divider, haptics, Icon, IconButton, PressableScale, Screen, shadow, space, Tag, Text } from '@/ui';
import { outcomeLook } from '@/ui/format';

import { ServiceSummary, useServiceSummary } from './ServiceSummary';
import { FixRecordForm } from './FixRecordForm';
import { fixLimits, fsmPreview, toFixInput, validateFix, type FixErrors, type FixForm } from './fixForm';
import { canEditFix, refForParts } from './fixRecord';
import { encodeRecheck } from './recheck';
import { RepairDraftGate, useRepairDraft, type Restored } from './RepairDraft';
import type { RepairContext } from './repairDraftStore';
import { RepairEvidence, type Evidence } from './RepairEvidence';

type Done = { kind: 'applied'; record: FixRecord } | { kind: 'queued'; summary: string; form: FixForm };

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
  return (
    <RepairDraftGate context={props.context}>
      {saved => !saved && props.loadingInitial ? props.loadingInitial :
        <Report key={JSON.stringify(props.context)} {...props} restored={saved} />}
    </RepairDraftGate>
  );
}

function Report({ context, restored, initial, symptom, symptomHint, unitName, siteName, externalRef, evidence, intro, submitLabel, accepted, onSubmit }: Props & { restored: Restored | null }) {
  const { form, after, changeForm, changeAfter, status } = useRepairDraft(context, initial, restored);
  const [rechecking, setRechecking] = useState(false);
  const sending = useRef(false);
  const [errors, setErrors] = useState<FixErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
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
      const outcome = await onSubmit(toFixInput(report, { id: uuidv7(), accepted }));
      if (outcome.state === 'rejected') {
        setError(outcome.message);
        haptics.error();
        return;
      }
      const record = outcome.state === 'applied' ? FixRecordSchema.safeParse(outcome.body) : null;
      haptics.success();
      setDone(record?.success
        ? { kind: 'applied', record: record.data }
        : { kind: 'queued', form: report, summary: fsmPreview(report, unitName) });
    } catch (e) {
      setError(describeError(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (done) {
    return <FixDone done={done} unitName={unitName} siteName={siteName} externalRef={externalRef} evidence={evidence} />;
  }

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

function FixDone({ done, unitName, siteName, externalRef, evidence }: { done: Done; unitName: string | null; siteName?: string | null; externalRef?: string | null; evidence?: Evidence | null }) {
  const handoff = useServiceSummary();
  const { user } = useSignedIn();
  const online = useOnline();
  const initial = done.kind === 'applied' ? done.record : undefined;
  const { data: updated } = useQuery({ queryKey: ['fix-record', initial?.id], initialData: initial, enabled: false });
  const fix = done.kind === 'applied' ? updated ?? done.record : null;
  const notes = done.kind === 'applied' ? (fix ?? done.record).notes : done.form.notes;
  const summary = done.kind === 'applied' ? (fix ?? done.record).fsm_summary : done.summary;
  const { root_cause, action } = done.kind === 'applied' ? (fix ?? done.record) : done.form;
  const parts = fix ? refForParts(fix.parts_used) : '';

  return (
    <>
      <ServiceSummary {...handoff} site={siteName} unit={unitName} />
      <Stack.Screen options={{ title: fix ? 'Visit complete' : 'Report saved', headerRight: () => <IconButton icon="content-copy" label="Copy service summary" onPress={() => void handoff.copy(summary)} /> }} />
      <Screen topInset={false} contentStyle={{ backgroundColor: color.bg.surface, flexGrow: 1 }} footer={
        <>
          <Button label="Copy service summary" iconRight="content-copy" size="large" block onPress={() => void handoff.copy(summary)} testID="copy-fsm" />
          <Button label="Back to jobs" variant="quiet" block onPress={() => router.dismissTo('/(tabs)')} testID="back-to-jobs" />
        </>
      }>
        <Card tone="canvas" style={styles.receipt} testID="fix-done">
          <View style={styles.row}>
            <Tag label={fix ? 'Job closed' : 'Saved on this phone'} tone={fix ? 'verified' : 'dark'} icon={fix ? 'check' : 'cloud-check-outline'} />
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
          <Text variant="subhead" tone="secondary">{fix ? (fix.outcome === 'pending' ? 'Outcome pending review' : outcomeLook(fix.outcome).label) : 'The repair will send when you’re back online.'}</Text>
        </Card>
        {fix && online && canEditFix(fix, user) ? (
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
