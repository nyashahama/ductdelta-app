import { useQueryClient } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import { useEffect, useRef, useState } from 'react';

import { getFixRecord } from '@/api/endpoints';
import { ContractError } from '@/api/errors';
import type { FixRecord, JobDetail } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { useData } from '@/offline/DataProvider';
import { useAppActive } from '@/offline/appState';
import { type Cached } from '@/offline/cache';
import { useOnline } from '@/offline/network';
import { readVisit } from '@/offline/visitRead';

import { customerRepair, serviceSummary } from './fixRecord';
import { useServiceSummary } from './ServiceSummary';

const unavailable = 'Nothing copied. Couldn’t check the report. Try again before sharing.';
const changed = 'Nothing copied. The report changed. Review it before copying.';

/** The receipt and report can stay open while another device corrects the repair. */
export function useRepairHandoff(fix?: Cached<FixRecord> | null) {
  const handoff = useServiceSummary();
  const api = useApi();
  const { cache } = useData();
  const client = useQueryClient();
  const online = useOnline();
  const focused = useIsFocused();
  const active = useAppActive();
  const [notice, setNotice] = useState('');
  const [checking, setChecking] = useState(false);
  const copying = useRef(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), [active, focused, online, fix]);

  // The receipt may stay mounted while the saved report is open. Its
  // last attempt says nothing about a later copy from the other screen.
  if (notice && (!focused || !active)) setNotice('');

  useEffect(() => {
    if (!active || !focused || !online || fix?.current_for_job !== false || fix._offline) return;
    // The job can still be mounted behind the receipt, showing the old
    // close-out until the next refresh. Leave a later report alone.
    const key = ['job', fix.job_id];
    const job = client.getQueryData<JobDetail>(key);
    if (job?.status !== 'closed' || job.fix_record_id !== fix.id) return;
    void client.invalidateQueries({ queryKey: key, exact: true });
    void client.invalidateQueries({ queryKey: ['jobs'] });
  }, [active, client, fix, focused, online]);

  async function check(customer: boolean, external?: AbortSignal) {
    if (!fix || !online || !focused || !active || pending.current || external?.aborted) return false;
    const key = ['fix-record', fix.id] as const;
    const before = client.getQueryState<FixRecord>(key);
    if (!before?.data || before.fetchStatus !== 'idle' || before.data.version !== fix.version) {
      setNotice(unavailable);
      return false;
    }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    external?.addEventListener('abort', cancel);
    pending.current = controller;
    setNotice('');
    try {
      const fresh = await readVisit(cache, client, key, async () => {
        const report = await getFixRecord(api, fix.id, { signal: controller.signal, retryBriefRefusal: true });
        if (report.job_id !== fix.job_id || report.asset_id !== fix.asset_id || report.version < fix.version) {
          throw new ContractError('fix-record', 'Expected the current report for this visit and unit');
        }
        return report;
      }, controller.signal);
      if (controller.signal.aborted) return false;
      const current = client.getQueryState(key);
      if (fresh._offline || current?.data !== before.data || current.fetchStatus !== 'idle') {
        setNotice(unavailable);
        return false;
      }
      // Reopening the job can retire this report without changing its version.
      if (customer && !fresh.current_for_job) {
        client.setQueryData(key, fresh);
        setNotice(fresh.current_for_job === false
          ? 'Nothing copied. This is an earlier visit.'
          : unavailable);
        return false;
      }
      if (fresh.version === fix.version && fresh.current_for_job === fix.current_for_job &&
          serviceSummary(fresh) === serviceSummary(fix) && customerRepair(fresh) === customerRepair(fix)) return true;
      client.setQueryData(key, fresh);
      setNotice(changed);
      return false;
    } catch {
      if (!controller.signal.aborted) setNotice(unavailable);
      return false;
    } finally {
      external?.removeEventListener('abort', cancel);
      pending.current = null;
    }
  }

  function verify(signal?: AbortSignal) {
    return check(true, signal);
  }

  // Checking the report and writing to the device are one action. The
  // clipboard may still be waiting for permission after the request ends.
  async function runCopy(action: () => Promise<void>) {
    if (!active || !focused || pending.current || copying.current) return;
    copying.current = true;
    setChecking(true);
    try {
      await action();
    } finally {
      copying.current = false;
      setChecking(false);
    }
  }

  function copy(summary: string) {
    return runCopy(async () => {
      // Only the office notes can be copied before sync or while offline.
      if (fix && online && !await check(false)) return;
      setNotice('');
      await handoff.copy(summary);
    });
  }

  // Unmount the customer confirmation when another message takes its place.
  const showCustomer = !!fix?.current_for_job && online && active && focused && !handoff.result;
  return { ...handoff, copy, verify, notice, checking, runCopy, showCustomer };
}
