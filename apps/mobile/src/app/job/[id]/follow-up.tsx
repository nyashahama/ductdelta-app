import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { View } from 'react-native';

import { ContractError, describeError, recordUnavailable } from '@/api/errors';
import { uuidv7 } from '@/api/ids';
import { JobSchema } from '@/api/schemas';
import { useApi, useSignedIn } from '@/auth/session';
import { CustomerUpdate } from '@/features/jobs/CustomerUpdate';
import { followUpKey, readOfficePlan, useFollowUp } from '@/features/jobs/FollowUpLink';
import { customerPlan, deletePlan, initialPlan, planOverdue, readPlan, results, savePlan, typedUpdateDate, validUpdateDate, type PlanDraft } from '@/features/jobs/followUp';
import { useJobScreen } from '@/features/jobs/useJobScreen';
import { StorageUnavailable } from '@/features/RecordUnavailable';
import { useData } from '@/offline/DataProvider';
import { useAppActive } from '@/offline/appState';
import { useOnline } from '@/offline/network';
import { Banner, Button, Card, Chip, Loading, Screen, SectionHeader, Text, TextField, useToast } from '@/ui';
import { useWorkTime } from '@/ui/useWorkTime';

export default function FollowUp() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useSignedIn();
  const { store } = useData();
  const local = useQuery({
    queryKey: ['local-plan', user.id, id], queryFn: () => readPlan(store, user.id, id),
    networkMode: 'always', retry: false, gcTime: 0, staleTime: Infinity,
  });
  return (
    <>
      <Stack.Screen options={{ title: 'Visit follow-up' }} />
      {local.isError ? <StorageUnavailable retry={() => void local.refetch()} />
        : local.isPending ? <Loading label="Checking saved draft" />
        : <Editor key={id} id={id} restored={local.data} />}
    </>
  );
}

function Editor({ id, restored }: { id: string; restored: PlanDraft | null }) {
  const { user } = useSignedIn();
  const { store } = useData();
  const api = useApi();
  const toast = useToast();
  const client = useQueryClient();
  const online = useOnline();
  const focused = useIsFocused();
  const active = useAppActive();
  const { nearbyDates } = useWorkTime();
  const { view, actions, blocked, query } = useJobScreen(id);
  const writable = !!(actions?.open && view.job.assigned_to && !view.local && !view.pendingAsset);
  const plan = useFollowUp(id, writable);
  const [draft, setDraft] = useState(restored);
  const latest = useRef(restored);
  const [storage, setStorage] = useState<'saving' | 'saved' | 'failed'>('saved');
  const [discarding, setDiscarding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [copyNotice, setCopyNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  // A warm query can still contain a promise the office has replaced.
  const checking = online && writable && (plan.isPending || plan.fetchStatus !== 'idle');
  const state = online && !checking && !plan.isError && writable ? plan.data : undefined;
  const current = state?.pending;
  const job = state?.job ?? view?.job;
  const unavailable = !writable || recordUnavailable(plan.error);
  if (!draft && !view) return blocked;
  if (!draft && checking) return <Loading label="Checking follow-up" />;
  const form = draft ?? (job && initialPlan(job, current));
  if (!form) return blocked;
  const { input } = form;
  const stale = !!job && (form.version !== job.version || form.asset !== (job.asset_id ?? null));
  const compare = !!current && !!draft && !editing && !stale;
  const readOnly = unavailable || stale || compare || (checking && !!plan.data?.pending && !editing);
  const locked = readOnly || busy;
  const showPlan = current && (stale || !editing);
  const owner = state?.owners.find(person => person.id === input.owner_id);
  const { today, tomorrow } = nearbyDates();
  const overdue = current && planOverdue(current, today);
  const validDate = validUpdateDate(input.update_by);
  const pastDate = validDate && (input.update_by < today || (overdue && input.update_by <= current.update_by));
  const ready = input.result && input.summary.trim() && input.next_action.trim() && owner && validDate && !pastDate;

  // Dispatch can change the promise without this screen losing focus.
  async function verifyUpdate(signal: AbortSignal) {
    if (!state || !current) return false;
    setCopyNotice('');
    const key = followUpKey(id, user.id);
    const fresh = await readOfficePlan(api, id, { signal, retryBriefRefusal: true }).catch(() => null);
    const cached = client.getQueryState(key);
    if (signal.aborted || cached?.data !== state || cached.fetchStatus !== 'idle') return false;
    if (!fresh) {
      setCopyNotice('Nothing copied. Couldn’t check the plan. Review it before trying again.');
      void plan.refetch();
      return false;
    }
    const next = fresh.pending;
    if (fresh.job.version === state.job.version && next?.owner_active && next.owner_id === current.owner_id &&
      !planOverdue(next, nearbyDates().today) && customerPlan(next) === customerPlan(current)) return true;
    client.setQueryData(key, fresh);
    setCopyNotice('Nothing copied. The plan changed. Review it before copying.');
    return false;
  }

  function edit(change: Partial<PlanDraft['input']>) {
    if (!form || locked || saving.current) return;
    const original = latest.current?.input ?? (state ? form.input : { ...form.input, owner_id: '' });
    const next = { ...form, key: uuidv7(), input: { ...original, ...change } };
    latest.current = next;
    setDraft(next);
    setStorage('saving');
    setError('');
    setDiscarding(false);
    void savePlan(store, user.id, id, next).then(() => {
      if (latest.current === next) setStorage('saved');
    }).catch(() => {
      if (latest.current === next) setStorage('failed');
    });
  }

  async function finish(submit: boolean) {
    if (!draft || saving.current || (submit && (locked || !ready || storage !== 'saved' || !state))) return;
    saving.current = true;
    setBusy(true);
    setError('');
    setCopyNotice('');
    try {
      if (submit) {
        const path = `/v1/jobs/${id}/follow-up`;
        const receipt = await api.post(path, draft.input, JobSchema, { ifMatch: draft.version, idempotencyKey: draft.key });
        if (receipt.id !== id || receipt.version <= draft.version || (receipt.asset_id ?? null) !== draft.asset) {
          throw new ContractError(path, 'Could not confirm the follow-up for this job and unit');
        }
        await Promise.all([plan.refetch(), client.invalidateQueries({ queryKey: ['job', id] }), client.invalidateQueries({ queryKey: ['jobs'] })]);
        toast('Follow-up saved · job still open');
      }
      await deletePlan(store, user.id, id, draft);
      latest.current = null;
      setDraft(null);
      setDiscarding(false);
      setEditing(false);
      void client.invalidateQueries({ queryKey: ['drafts'] });
    } catch (reason) {
      setError(describeError(reason));
      if (submit) void plan.refetch();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <Screen key={showPlan ? 'office' : 'editor'} topInset={false} scrollLabel="Visit follow-up">
      <Text variant="headline">{job?.external_ref || view?.job.asset?.site_name || 'Incomplete visit'}</Text>
      {showPlan ? null : <Text variant="callout" tone="secondary">Keep the job open. Describe the work in plain language for the customer.</Text>}
      {unavailable ? <Banner tone="danger">Check the assignment, job status and unsent changes before editing.</Banner>
        : !online ? <Banner tone="offline">Draft only. Reconnect to check the plan and save to the office.</Banner>
        : checking ? <Text tone="secondary" accessibilityLiveRegion="polite">Checking the office plan and owner…</Text>
        : plan.isError ? <Banner tone="danger">{describeError(plan.error)}</Banner> : null}
      {copyNotice && !editing ? <Banner tone="unverified">{copyNotice}</Banner> : null}
      {showPlan && current ? <>
        <SectionHeader title="Current plan" />
        <Text variant="headline">{results[current.result]} · {current.owner_name}</Text>
        {compare ? <Text accessibilityLiveRegion="polite">Your draft is below. Check this plan before replacing it.</Text> : null}
        {current.owner_active && !overdue ? (
          focused && active && <CustomerUpdate key={job?.version} text={customerPlan(current)} verify={verifyUpdate} />
        ) : <>
          {!current.owner_active && <Banner tone="unverified">Inactive owner. Choose a new owner.</Banner>}
          {overdue && <Banner tone="unverified">Update overdue. Save a new date before sharing this plan.</Banner>}
          <Text selectable>{current.summary}{'\n'}{current.next_action} · {current.update_by}</Text>
        </>}
        {!draft ? <Button label="Edit follow-up" variant="ghost" disabled={busy} onPress={() => setEditing(true)} /> : null}
      </> : null}
      {stale ? <Banner tone="unverified">The job changed. Review your draft and the current plan. Discard the draft to start again.</Banner> : null}
      {online && (stale || unavailable || plan.isError || error) ? <Button label="Refresh job and plan" variant="secondary" loading={plan.isFetching}
        onPress={() => { void query.refetch(); if (writable) void plan.refetch(); }} /> : null}
      {draft || (!unavailable && !showPlan) ? <>
        <SectionHeader title={draft ? 'Your draft' : 'Visit result'} />
        {readOnly ? <DraftSummary input={input} owner={owner?.name} /> : <>
          {(Object.keys(results) as (keyof typeof results)[]).map(result => (
            <Button key={result} label={results[result]} variant={input.result === result ? 'primary' : 'ghost'}
              selected={input.result === result} disabled={locked} onPress={() => edit({ result })} />
          ))}
          <TextField label="Work done and current service" value={input.summary} multiline maxLength={1000}
            editable={!locked} onChangeText={summary => edit({ summary })} />
          <TextField label="Next action" value={input.next_action} multiline maxLength={500}
            editable={!locked} onChangeText={next_action => edit({ next_action })} />
          <SectionHeader title="Owner" />
          {state && !owner ? <Banner tone="unverified">Choose an active owner before saving.</Banner> : null}
          {state ? state.owners.map(person => (
            <Button key={person.id} label={person.name} selected={person.id === input.owner_id} disabled={locked}
              variant={person.id === input.owner_id ? 'primary' : 'ghost'} onPress={() => edit({ owner_id: person.id })} />
          )) : !online ? <Text tone="secondary">Check the owner when connected.</Text> : null}
          <TextField label="Next customer update by" placeholder="YYYY-MM-DD" hint="Company time · enter 8 digits, year first"
            inputMode="numeric" value={input.update_by} maxLength={10} editable={!locked}
            error={pastDate ? 'Choose today or a later date in company time.'
              : input.update_by.length === 10 && !validDate ? 'Enter a real date in YYYY-MM-DD format.' : null}
            onChangeText={value => edit({ update_by: typedUpdateDate(value) })} />
          {!locked ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Chip label="Today" accessibilityHint={today} selected={input.update_by === today} onPress={() => edit({ update_by: today })} />
            <Chip label="Tomorrow" accessibilityHint={tomorrow} selected={input.update_by === tomorrow} onPress={() => edit({ update_by: tomorrow })} />
          </View> : null}
        </>}
        {draft && storage === 'failed' ? <Banner tone="danger">Draft could not be saved. Keep this screen open and edit to retry.</Banner>
          : draft ? <Text tone="secondary">{storage === 'saving' ? 'Saving draft…' : 'Draft saved on this phone'}</Text> : null}
        {error ? <Banner tone="danger">{error}</Banner> : null}
        {compare ? <Button label="Continue editing draft" variant="secondary" disabled={busy} onPress={() => setEditing(true)} /> : null}
        {state && !readOnly ? <Button label="Save follow-up" size="large" loading={busy}
          disabled={!ready || !draft || storage !== 'saved'} onPress={() => void finish(true)} /> : null}
        {editing && !draft && current ? <Button label="Cancel edit" variant="quiet" onPress={() => setEditing(false)} /> : null}
        {draft ? discarding ? <>
          <Button label="Confirm discard" variant="danger" disabled={busy} onPress={() => void finish(false)} />
          <Button label="Keep draft" variant="quiet" onPress={() => setDiscarding(false)} />
        </> : <Button label="Discard draft" variant="quiet" disabled={busy} onPress={() => setDiscarding(true)} /> : null}
      </> : null}
    </Screen>
  );
}

function DraftSummary({ input, owner }: { input: PlanDraft['input']; owner?: string }) {
  const ownerLabel = owner ? `Owner · ${owner}` : input.owner_id ? 'Owner unavailable' : 'No owner chosen';
  return <Card testID="plan-draft-summary" style={{ gap: 8 }}>
    <Text variant="headline">{input.result ? results[input.result] : 'No result chosen'}</Text>
    <Text variant="smallStrong">{ownerLabel}</Text>
    <Text>{input.update_by ? `Next update · ${input.update_by}` : 'No update date chosen'}</Text>
    <Text variant="footnote" tone="secondary">Work done and current service</Text>
    <Text selectable>{input.summary.trim() || 'No summary yet'}</Text>
    <Text variant="footnote" tone="secondary">Next action</Text>
    <Text selectable>{input.next_action.trim() || 'No next action yet'}</Text>
  </Card>;
}
