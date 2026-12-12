import { useQueryClient } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { Stack } from 'expo-router';
import { useRef, useState } from 'react';

import { ApiError, describeError } from '@/api/errors';
import { updateFixRecord } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import type { FixRecord } from '@/api/schemas';
import { useApi, useSignedIn } from '@/auth/session';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, Button, Screen, Text, useToast } from '@/ui';

import { FixRecordForm } from './FixRecordForm';
import { validateFix, type FixErrors } from './fixForm';
import { canEditFix, editSummary, fixFromRecord, toFixPatch } from './fixRecord';
import { useCanEditFix } from './useCanEditFix';

export function RepairDetails({ fix, siteName, unitRefrigerant, onDismiss }: { fix: FixRecord; siteName?: string; unitRefrigerant: string | null; onDismiss: () => void }) {
  const api = useApi();
  const toast = useToast();
  const { user } = useSignedIn();
  const { cache } = useData();
  const online = useOnline();
  const queries = useQueryClient();
  const [form, setForm] = useState(() => fixFromRecord(fix, unitRefrigerant));
  const [version] = useState(fix.version);
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<FixErrors>({});
  const [busy, setBusy] = useState(false);
  const request = useRef<{ key: string; fingerprint: string } | null>(null);
  const sending = useRef(false);
  const [conflict, setConflict] = useState(false);
  const changed = conflict || version !== fix.version;
  const allowed = useCanEditFix(fix, user);

  async function copyEdits() {
    const copied = await Clipboard.setStringAsync(editSummary(form), { android: { isSensitive: true } }).catch(() => false);
    toast(copied ? 'Edits copied' : 'Could not copy the edits. Select the text in each field.', copied ? 'success' : 'warning');
  }

  async function save() {
    if (sending.current || changed || !online || !canEditFix(fix, user)) return;
    const errors = validateFix(form, { symptomRequired: false });
    setErrors(errors);
    if (Object.keys(errors).length) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const patch = toFixPatch(form);
    const fingerprint = JSON.stringify(patch);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: uuidv7() };
    try {
      const updated = await updateFixRecord(api, fix.id, version, request.current.key, patch);
      queries.setQueryData(['fix-record', fix.id], updated);
      void cache.putDoc(`fix:${fix.id}`, updated).catch(() => undefined);
      void queries.invalidateQueries({ queryKey: ['asset', fix.asset_id] });
      void queries.invalidateQueries({ queryKey: ['jobs'] });
      void queries.invalidateQueries({ queryKey: ['job', fix.job_id] });
      toast('Repair report updated');
      onDismiss();
    } catch (err) {
      if (err instanceof ApiError && err.status === 412) {
        void queries.invalidateQueries({ queryKey: ['fix-record', fix.id] });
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
      <Screen topInset={false} footer={
        <>
          {changed || !allowed ?
            <Button label="Copy my edits" size="large" icon="content-copy" block onPress={() => void copyEdits()} /> :
            <Button label="Save changes" size="large" block loading={busy} disabled={!online} onPress={() => void save()} testID="save-report" />}
          <Button label={changed ? 'View updated report' : allowed ? 'Cancel' : 'Back to report'} variant="quiet" block onPress={onDismiss} disabled={busy} />
        </>
      }>
        <Text variant="display" accessibilityRole="header">Repair details</Text>
        {changed || !allowed ? (
          <Banner tone="danger" title={changed ? 'This report changed while you were editing.' : 'The editing window has closed.'}>
            Copy your edits before leaving this screen. They won’t replace the saved report.
          </Banner>
        ) : !online ? <Banner tone="offline">Reconnect to edit the report.</Banner> : null}
        {error && !changed && allowed ? <Banner tone="danger">{error}</Banner> : null}
        <FixRecordForm form={form} onChange={next => { if (!sending.current) setForm(next); }} errors={errors} symptom="hidden" mode="edit" />
        {user.role === 'tech' && allowed && !changed ? (
          <Banner tone="info">You can edit for 24 hours or until a lead reviews the report.</Banner>
        ) : null}
      </Screen>
    </>
  );
}
