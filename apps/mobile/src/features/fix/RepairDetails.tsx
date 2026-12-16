import { useQueryClient } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { Stack, usePreventRemove } from 'expo-router';
import { useRef, useState } from 'react';
import { Keyboard } from 'react-native';

import { ApiError, ContractError, describeError } from '@/api/errors';
import { updateFixRecord } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import type { FixRecord } from '@/api/schemas';
import { useApi, useSignedIn } from '@/auth/session';
import { commonText, errorText, repairText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, Button, Card, Screen, SectionHeader, Sheet, Text, useToast } from '@/ui';
import { useRetryLabel } from '@/ui/useRetryDelay';

import { ReportUnit } from './ReportUnit';
import { RepairFields } from './RepairFields';
import { FollowUpReading } from './FollowUpReading';
import { useRepairScroll } from './RepairSection';
import { FixRecordForm } from './FixRecordForm';
import { fixLimits, splitVerification, validateFix, withVerification, type FixErrors } from './fixForm';
import { canEditFix, editSummary, fixFromRecord, newerReport, toFixPatch } from './fixRecord';
import { encodeRecheck, splitRecheck } from './recheck';
import type { Evidence } from './RepairEvidence';
import { useCanEditFix } from './useCanEditFix';
import { useRepairEntry } from './useRepairEntry';
import type { RepairDraft } from './repairDraftStore';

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
  const [retryLabel, delayRetry] = useRetryLabel(fix.id);
  const queries = useQueryClient();
  // Keep the draft tied to the version we opened, even if a newer report
  // arrives while the technician is editing or copying their changes.
  const [initial] = useState(() => ({
    evidence, version: fix.version, original: fix.notes,
    ...(evidence ? splitRecheck(fix.notes, evidence.card, evidence.quantity) : { after: null, notes: fix.notes ?? '' }),
  }));
  const { version } = initial;
  const { draft, read, changeForm, changeAfter } = useRepairEntry(() => ({
    form: { ...fixFromRecord(fix, unitRefrigerant), ...splitVerification(initial.notes) }, after: initial.after,
  }));

  function reportFor({ form: input, after }: RepairDraft) {
    const form = withVerification(input);
    return initial.evidence && after !== null
      ? { ...form, notes: encodeRecheck(form.notes, initial.evidence.card, initial.evidence.quantity, after, initial.original) }
      : form;
  }

  const { form, after } = draft;
  const report = reportFor(draft);
  const tooLong = report.notes.length > fixLimits.notes;
  const fingerprint = JSON.stringify(toFixPatch(report));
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
      toast(repairText.savingEdits, 'info');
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
    const copied = await Clipboard.setStringAsync(editSummary(reportFor(read())), { android: { isSensitive: true } }).catch(() => false);
    toast(copied ? repairText.editsCopied : repairText.copyEditsFailed, copied ? 'success' : 'warning');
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
    if (sending.current || changed || retryLabel || !online || !canEditFix(fix, user)) return;
    const entry = read();
    const latest = reportFor(entry);
    const errors = validateFix(latest, { symptomRequired: false });
    if (latest.service_result && !latest.verification?.trim() &&
        (latest.service_result === 'unverified' || !initial.evidence || entry.after === null)) {
      errors.verification = latest.service_result === 'unverified' ? repairText.unverifiedReason : repairText.verificationHint;
    }
    setErrors(errors);
    if (Object.keys(errors).length || latest.notes.length > fixLimits.notes) return;
    const patch = toFixPatch(latest);
    const fingerprint = JSON.stringify(patch);
    if (fingerprint === opened) return;
    Keyboard.dismiss();
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: uuidv7() };
      const response = await updateFixRecord(api, fix.id, version, request.current.key, patch);
      const updated = newerReport(fix, response);
      if (!updated) throw new ContractError('repair report', 'Expected an updated copy of this report');
      rememberReport(updated);
      void queries.invalidateQueries({ queryKey: ['asset', fix.asset_id] });
      void queries.invalidateQueries({ queryKey: ['jobs'] });
      void queries.invalidateQueries({ queryKey: ['job', fix.job_id] });
      toast(repairText.updated);
      setLeaving(true);
      allowExit();
      onDismiss();
    } catch (err) {
      if (err instanceof ApiError && err.status === 412) {
        const current = newerReport(fix, err.problem?.current);
        if (current) rememberReport(current);
        else void queries.invalidateQueries({ queryKey: ['fix-record', fix.id] });
        setConflict(true);
      } else if (err instanceof ApiError && err.status === 429 && err.retryAfterSeconds) {
        delayRetry(err.retryAfterSeconds);
        setError(errorText.rateLimitForm);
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
      <Stack.Screen options={{ title: siteName ?? commonText.repairReport }} />
      <Screen scrollProps={scroll.scrollProps} topInset={false}
        secondaryAction={<Button label={hasNewer ? repairText.viewUpdated : changed || !allowed ? repairText.backToReport : commonText.cancel} variant="quiet" block onPress={onDismiss} disabled={busy} />}
        footer={changed || !allowed
          ? <Button label={repairText.copyEdits} size="large" icon="content-copy" block onPress={() => void copyEdits()} />
          : <Button label={retryLabel ?? commonText.saveChanges} size="large" block loading={busy}
              disabled={!online || tooLong || unchanged || !!retryLabel} onPress={() => void save()} testID="save-report" />}
      >
        <Text variant="display" accessibilityRole="header">{repairText.details}</Text>
        <ReportUnit name={unit} serial={serial} />
        {changed || !allowed ? (
          <Banner tone="danger" revealIn={scroll.scrollProps.ref} title={changed ? repairText.editConflict : repairText.windowClosed}>
            {repairText.editsWarning}
          </Banner>
        ) : !online ? <Banner tone="offline">{repairText.editOffline}</Banner> : null}
        {error && !changed && allowed ? <Banner tone="danger" revealIn={scroll.scrollProps.ref}>{error}</Banner> : null}
        {hasNewer ? (
          <>
            <Card tone="outline" testID="saved-repair">
              <SectionHeader title={repairText.savedReport} />
              <RepairFields fix={fix} includeCause />
            </Card>
            <SectionHeader title={repairText.yourEdits} />
          </>
        ) : conflict ? (
          <Button label={repairText.reload} variant="ghost" icon="refresh" disabled={!online}
            onPress={() => void queries.invalidateQueries({ queryKey: ['fix-record', fix.id] })} />
        ) : null}
        {initial.evidence && <FollowUpReading evidence={initial.evidence} after={after} changeAfter={changeAfter} busy={busy} />}
        <FixRecordForm busy={busy} scroll={scroll} form={form} measured={!!initial.evidence && after !== null} onChange={next => { if (!sending.current) changeForm(next); }} errors={errors} symptom="hidden" mode="edit" />
        {tooLong && <Banner tone="danger">{repairText.shortenNotes}</Banner>}
        {user.role === 'tech' && allowed && !changed ? (
          <Banner tone="info">{repairText.editTime}</Banner>
        ) : null}
      </Screen>
      <Sheet visible={!!exit} onClose={() => setExit(null)} title={repairText.discardEditsTitle} testID="discard-report-edits"
        footer={<>
          <Button label={commonText.keepEditing} size="large" block onPress={() => setExit(null)} />
          <Button label={commonText.discardEdits} variant="danger" block onPress={discard} />
        </>}>
        <Text>{repairText.loseChanges}</Text>
      </Sheet>
    </>
  );
}
