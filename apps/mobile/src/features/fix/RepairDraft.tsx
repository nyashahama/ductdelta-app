import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useRef, useState, type ReactNode } from 'react';
import { View } from 'react-native';

import { useSignedIn } from '@/auth/session';
import { StorageUnavailable } from '@/features/RecordUnavailable';
import { useDraftExit } from '@/features/useDraftExit';
import { commonText, draftText, repairText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { Banner, Button, Card, ListRow, Loading, Screen, Sheet, space, Text } from '@/ui';

import type { FixForm } from './fixForm';
import { useRepairEntry } from './useRepairEntry';
import {
  discardRepairDraft, jobRepairContext, readRepairDraft, writeRepairDraft,
  type RepairContext, type RepairDraft, type RepairSnapshot,
} from './repairDraftStore';

export type Restored = RepairDraft & { changedReading: boolean };

export function DraftContents({ form }: { form: FixForm }) {
  const fields = [
    [repairText.serviceResult, form.service_result && repairText.serviceResults[form.service_result]],
    [commonText.symptom, form.symptom], [commonText.cause, form.root_cause], [commonText.workDone, form.action], [repairText.verification, form.verification], [commonText.notes, form.notes],
    [commonText.faultCodes, [...form.fault_codes, form.pendingCode].filter(Boolean).join(' · ')],
    [commonText.parts, form.parts.map(p => `${p.quantity} × ${p.part_number} ${p.description}`).join('\n')],
    [commonText.refrigerant, form.refrigerant.map(r =>
      repairText.draftGas(r.refrigerant, r.recovered, r.charged)).join('\n')],
  ];
  return (
    <Card style={{ gap: space.sm }}>
      {fields.map(([label, value]) => value ? (
        <View key={label}>
          <Text variant="smallStrong" tone="secondary">{label}</Text>
          <Text selectable>{value}</Text>
        </View>
      ) : null)}
    </Card>
  );
}

function useSavedRepair(context: RepairContext) {
  const { store } = useData();
  const { user } = useSignedIn();
  return useQuery({
    queryKey: ['repair-draft', user.id, context],
    queryFn: () => readRepairDraft(store, user.id, context),
    // Reopening immediately can beat collection of the previous screen.
    networkMode: 'always', gcTime: 0, staleTime: Infinity, refetchOnMount: 'always', retry: false,
  });
}

// A failed equipment selection can leave an unfinished draft with no unit.
// Allow reading it without opening an editor or changing its destination.
export function UnlinkedRepair({ jobId }: { jobId: string }) {
  const [visible, setVisible] = useState(false);
  return <>
    <ListRow title={draftText.previewRepair} icon="file-document-outline" onPress={() => setVisible(true)} />
    {visible && <RepairPreview jobId={jobId} close={() => setVisible(false)} />}
  </>;
}

function RepairPreview({ jobId, close }: { jobId: string; close: () => void }) {
  const saved = useSavedRepair(jobRepairContext({ id: jobId }, null));
  return (
    <Sheet visible expanded title={commonText.repairReport} onClose={close}>
      {saved.isPending || !saved.isFetchedAfterMount ? <Loading label={draftText.openingReport} /> : saved.isError ? <>
        <Banner tone="danger" title={commonText.readFailed}>{commonText.checkStorage}</Banner>
        <Button label={commonText.tryAgain} block onPress={() => void saved.refetch()} />
      </> : saved.data ? <>
        <Text variant="callout">{draftText.checkEquipment}</Text>
        <DraftContents form={saved.data.form} />
      </> : <Text>{draftText.missingReport}</Text>}
      <Button label={commonText.done} variant="quiet" block onPress={close} />
    </Sheet>
  );
}

export function RepairDraftGate({ context, children }: {
  context: RepairContext;
  children: (draft: Restored | null) => ReactNode;
}) {
  const { store } = useData();
  const { user } = useSignedIn();
  const [confirm, setConfirm] = useState<RepairSnapshot | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [failure, setFailure] = useState<'changed' | 'storage' | null>(null);
  const saved = useSavedRepair(context);
  if (saved.isPending || !saved.isFetchedAfterMount) return <Loading label={draftText.openingReport} />;
  if (saved.isError) return <StorageUnavailable retry={() => void saved.refetch()} />;
  if (!saved.data || saved.data.status === 'ready') return children(saved.data);

  async function discard() {
    if (!confirm || discarding) return;
    setDiscarding(true);
    try {
      const removed = await discardRepairDraft(store, user.id, context, confirm);
      setFailure(removed ? null : 'changed');
      await saved.refetch();
    } catch {
      setFailure('storage');
    } finally {
      setConfirm(null);
      setDiscarding(false);
    }
  }

  const { form, snapshot } = saved.data;
  const manual = saved.data.status === 'manual-draft';
  return (
    <Screen topInset={false}>
      {manual ? <>
        <Banner title={repairText.saved} tone="info">
          {repairText.checkNotes}
        </Banner>
        <Button label={commonText.resumeRepair} disabled={discarding}
          onPress={() => router.replace({ pathname: '/session/[id]/close', params: { id: context.id, manual: '1' } })} />
      </> : saved.data.status === 'safety-stop' ? (
        <Banner title={repairText.guidanceStopped} tone="danger">
          {form.workReviewed ? repairText.hiddenCause : repairText.hiddenSuggestions}
        </Banner>
      ) : saved.data.status === 'reopened' ? (
        <Banner title={repairText.reopened} tone="unverified">
          {repairText.earlierNotes}
        </Banner>
      ) : (
        <Banner title={repairText.wrongRepair} tone="unverified">
          {repairText.checkBeforeRestart}
        </Banner>
      )}
      <DraftContents form={form} />
      {failure === 'changed' && <Banner tone="unverified">{draftText.changedReport}</Banner>}
      {failure === 'storage' && <Banner tone="danger">{draftText.clearFailed}</Banner>}
      <Button label={manual ? repairText.startSuggestion : repairText.startReport} variant={manual ? 'secondary' : 'primary'} onPress={() => setConfirm(snapshot)} />
      <Sheet title={repairText.discardPrior} subtitle={repairText.removeDraft}
        visible={!!confirm} onClose={() => { if (!discarding) setConfirm(null); }}>
        <Button label={draftText.discard} variant="danger" onPress={discard} loading={discarding} />
        <Button label={draftText.keep} variant="quiet" disabled={discarding} onPress={() => setConfirm(null)} />
      </Sheet>
    </Screen>
  );
}

export function useRepairDraft(context: RepairContext, initial: FixForm, restored: Restored | null) {
  const { user } = useSignedIn();
  const { store } = useData();
  const { draft, read, changeForm, changeAfter } = useRepairEntry(() => restored ?? { form: initial, after: null }, update);
  const [status, setStatus] = useState<'clean' | 'saving' | 'saved' | 'failed'>(restored ? 'saved' : 'clean');
  const latest = useRef(0);
  const exit = useDraftExit(draft, status, () => setStatus('clean'));

  function update(next: RepairDraft) {
    exit.keep();
    setStatus('saving');
    const revision = ++latest.current;
    // LocalStore serializes these writes with the final outbox transaction.
    void writeRepairDraft(store, user.id, context, next).catch(() => false).then(ok => {
      if (revision === latest.current) setStatus(ok ? 'saved' : 'failed');
    });
  }

  return {
    ...draft, read, changeForm, changeAfter, status, exit,
    retry: () => { if (status === 'failed') update(read()); },
  };
}
