import { useQueryClient } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { Stack, usePreventRemove } from 'expo-router';
import { useRef, useState } from 'react';

import { ApiError, ContractError, describeError } from '@/api/errors';
import { updateFixRecord } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import type { FixRecord } from '@/api/schemas';
import { useApi, useSignedIn } from '@/auth/session';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, Button, Card, Screen, SectionHeader, Sheet, Text, useToast } from '@/ui';

import { ReportUnit } from './ReportUnit';
import { RepairFields } from './RepairFields';
import { FollowUpReading } from './FollowUpReading';
import { useRepairScroll } from './RepairSection';
import { FixRecordForm } from './FixRecordForm';
import { fixLimits, validateFix, type FixErrors } from './fixForm';
import { canEditFix, editSummary, fixFromRecord, newerReport, toFixPatch } from './fixRecord';
import { encodeRecheck, splitRecheck } from './recheck';
import type { Evidence } from './RepairEvidence';
import { useCanEditFix } from './useCanEditFix';

type Props = {
  fix: FixRecord;
  evidence?: Evidence | null;
  siteName?: string;
  unit: string | null;
  serial?: string | null;
  unitRefrigerant: string | null;
  onDismiss: () => void;
};

export function RepairDetails({ fix, siteName, unit, serial, unitRefrigerant, evidence, onDismiss }: Props) {
  const api = useApi();
  const toast = useToast();
  const { user } = useSignedIn();
  const { cache } = useData();
  const online = useOnline();
  const scroll = useRepairScroll();
  const queries = useQueryClient();
  // Keep the draft tied to the version we opened, even if a newer report
  // arrives while the technician is editing or copying their changes.
  const [initial] = useState(() => ({
    evidence, version: fix.version, original: fix.notes,
    ...(evidence ? splitRecheck(fix.notes, evidence.card, evidence.quantity) : { after: null, notes: fix.notes ?? '' }),
  }));
  const { version } = initial;
  const [form, setForm] = useState(() => ({ ...fixFromRecord(fix, unitRefrigerant), notes: initial.notes }));
  const [after, setAfter] = useState(initial.after);
  const report = initial.evidence && after !== null
    ? { ...form, notes: encodeRecheck(form.notes, initial.evidence.card, initial.evidence.quantity, after, initial.original) }
    : form;
  const tooLong = report.notes.length > fixLimits.notes;
  const patch = toFixPatch(report);
  const fingerprint = JSON.stringify(patch);
  const [opened] = useState(fingerprint);
  // Allow validation of partial quantities even if their numeric fallback
  // happens to match the saved value.
  const unchanged = fingerprint === opened && !Object.keys(validateFix(form, { symptomRequired: false })).length;
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<FixErrors>({});
  const [busy, setBusy] = useState(false);
  const request = useRef<{ key: string; fingerprint: string } | null>(null);
  const sending = useRef(false);
  const [conflict, setConflict] = useState(false);
  const hasNewer = fix.version > version;
  const changed = conflict || hasNewer;
  const allowed = useCanEditFix(fix, user);
  const [exit, setExit] = useState<{ repeat: () => void } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const allowExit = usePreventRemove(!unchanged && !leaving, ({ repeat }) => {
    if (sending.current) {
      toast('Saving your edits. Wait for confirmation.', 'info');
      return;
    }
    setExit({ repeat });
  });

  function discard() {
    if (!exit || sending.current) return;
    setLeaving(true);
    setExit(null);
    exit.repeat();
  }

  async function copyEdits() {
    const copied = await Clipboard.setStringAsync(editSummary(report), { android: { isSensitive: true } }).catch(() => false);
    toast(copied ? 'Edits copied' : 'Could not copy the edits. Select the text in each field.', copied ? 'success' : 'warning');
  }

  function rememberReport(updated: FixRecord) {
    const key = ['fix-record', fix.id];
    const visible = queries.getQueryData<FixRecord>(key);
    if (!visible || visible.version >= updated.version) return;
    void queries.cancelQueries({ queryKey: key });
    queries.setQueryData(key, updated);
    void cache.putDoc(`fix:${fix.id}`, updated).catch(() => undefined);
  }

  async function save() {
    if (sending.current || changed || unchanged || tooLong || !online || !canEditFix(fix, user)) return;
    const errors = validateFix(form, { symptomRequired: false });
    setErrors(errors);
    if (Object.keys(errors).length) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: uuidv7() };
    try {
      const response = await updateFixRecord(api, fix.id, version, request.current.key, patch);
      const updated = newerReport(fix, response);
      if (!updated) throw new ContractError('repair report', 'Expected an updated copy of this report');
      rememberReport(updated);
      void queries.invalidateQueries({ queryKey: ['asset', fix.asset_id] });
      void queries.invalidateQueries({ queryKey: ['jobs'] });
      void queries.invalidateQueries({ queryKey: ['job', fix.job_id] });
      toast('Repair report updated');
      setLeaving(true);
      allowExit();
      onDismiss();
    } catch (err) {
      if (err instanceof ApiError && err.status === 412) {
        const current = newerReport(fix, err.problem?.current);
        if (current) rememberReport(current);
        else void queries.invalidateQueries({ queryKey: ['fix-record', fix.id] });
        setConflict(true);
      } else {
        setError(describeError(err));
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: siteName ?? 'Repair report' }} />
      <Screen scrollProps={scroll.scrollProps} topInset={false}
        secondaryAction={<Button label={hasNewer ? 'View updated report' : changed || !allowed ? 'Back to report' : 'Cancel'} variant="quiet" block onPress={onDismiss} disabled={busy} />}
        footer={changed || !allowed
          ? <Button label="Copy my edits" size="large" icon="content-copy" block onPress={() => void copyEdits()} />
          : <Button label="Save changes" size="large" block loading={busy} disabled={!online || tooLong || unchanged} onPress={() => void save()} testID="save-report" />}
      >
        <Text variant="display" accessibilityRole="header">Repair details</Text>
        <ReportUnit name={unit} serial={serial} />
        {changed || !allowed ? (
          <Banner tone="danger" title={changed ? 'This report changed while you were editing.' : 'The editing window has closed.'}>
            Copy your edits before leaving this screen. They won’t replace the saved report.
          </Banner>
        ) : !online ? <Banner tone="offline">Reconnect to edit the report.</Banner> : null}
        {error && !changed && allowed ? <Banner tone="danger">{error}</Banner> : null}
        {hasNewer ? (
          <>
            <Card tone="outline" testID="saved-repair">
              <SectionHeader title="Saved report" />
              <RepairFields fix={fix} includeCause />
            </Card>
            <SectionHeader title="Your unsaved edits" />
          </>
        ) : conflict ? (
          <Button label="Reload saved report" variant="ghost" icon="refresh" disabled={!online}
            onPress={() => void queries.invalidateQueries({ queryKey: ['fix-record', fix.id] })} />
        ) : null}
        {initial.evidence && <FollowUpReading evidence={initial.evidence} after={after} changeAfter={setAfter} busy={busy} />}
        <FixRecordForm busy={busy} scroll={scroll} form={form} onChange={next => { if (!sending.current) setForm(next); }} errors={errors} symptom="hidden" mode="edit" />
        {tooLong && <Banner tone="danger">Shorten the service notes to leave room for the repair check.</Banner>}
        {user.role === 'tech' && allowed && !changed ? (
          <Banner tone="info">You can edit for 24 hours or until a lead reviews the report.</Banner>
        ) : null}
      </Screen>
      <Sheet visible={!!exit} onClose={() => setExit(null)} title="Discard report edits?" testID="discard-report-edits"
        footer={<>
          <Button label="Keep editing" size="large" block onPress={() => setExit(null)} />
          <Button label="Discard edits" variant="danger" block onPress={discard} />
        </>}>
        <Text>Your changes will be lost. The saved report will stay as it is.</Text>
      </Sheet>
    </>
  );
}
