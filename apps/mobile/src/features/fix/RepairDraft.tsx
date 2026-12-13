import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useRef, useState, type ReactNode } from 'react';
import { View } from 'react-native';

import { useSignedIn } from '@/auth/session';
import { StorageUnavailable } from '@/features/RecordUnavailable';
import { useDraftExit } from '@/features/useDraftExit';
import { useData } from '@/offline/DataProvider';
import { Banner, Button, Card, Loading, Screen, Sheet, space, Text } from '@/ui';

import { enteredCodes, type FixForm } from './fixForm';
import { readRepairDraft, writeRepairDraft, type RepairContext, type RepairDraft } from './repairDraftStore';

export type Restored = RepairDraft & { changedReading: boolean };

export function DraftContents({ form }: { form: FixForm }) {
  const fields = [
    ['Symptom', form.symptom], ['Cause', form.root_cause], ['Work done', form.action], ['Notes', form.notes],
    ['Fault codes', enteredCodes(form).join(' · ')],
    ['Parts', form.parts.map(p => `${p.quantity} × ${p.part_number} ${p.description}`).join('\n')],
    ['Refrigerant', form.refrigerant.map(r =>
      `${r.refrigerant} · ${r.recovered || '—'} lb recovered · ${r.charged || '—'} lb charged`).join('\n')],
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

export function RepairDraftGate({ context, children }: {
  context: RepairContext;
  children: (draft: Restored | null) => ReactNode;
}) {
  const { store } = useData();
  const { user } = useSignedIn();
  const [confirm, setConfirm] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [failed, setFailed] = useState(false);
  const saved = useQuery({
    queryKey: ['repair-draft', user.id, context],
    queryFn: () => readRepairDraft(store, user.id, context),
    networkMode: 'always', gcTime: 0, staleTime: Infinity, retry: false,
  });
  if (saved.isPending) return <Loading label="Opening report" />;
  if (saved.isError) return <StorageUnavailable retry={() => void saved.refetch()} />;
  if (!saved.data || saved.data.status === 'ready') return children(saved.data);

  async function discard() {
    setDiscarding(true);
    const removed = await writeRepairDraft(store, user.id, context, null).catch(() => false);
    if (removed) await saved.refetch();
    setFailed(!removed);
    setConfirm(false);
    setDiscarding(false);
  }

  const { form } = saved.data;
  const manual = saved.data.status === 'manual-draft';
  return (
    <Screen topInset={false}>
      {manual ? <>
        <Banner title="Your repair draft is saved" tone="info">
          Check your notes below. You can finish your report or start over with the suggested cause.
        </Banner>
        <Button label="Resume repair draft" disabled={discarding}
          onPress={() => router.replace({ pathname: '/session/[id]/close', params: { id: context.id, manual: '1' } })} />
      </> : saved.data.status === 'reopened' ? (
        <Banner title="This job was reopened" tone="unverified">
          These notes are from an earlier visit. Check them before starting a new report.
        </Banner>
      ) : (
        <Banner title="This draft belongs to a different repair" tone="unverified">
          Check the unit, diagnosis and previous notes before starting a new report.
        </Banner>
      )}
      <DraftContents form={form} />
      {failed && <Banner tone="danger">Could not clear the old draft. Try again.</Banner>}
      <Button label={manual ? 'Start from suggestion' : 'Start a new report'} variant={manual ? 'secondary' : 'primary'} onPress={() => setConfirm(true)} />
      <Sheet title="Discard the previous draft?" subtitle="The old draft will be removed from this phone."
        visible={confirm} onClose={() => setConfirm(false)}>
        <Button label="Discard draft" variant="danger" onPress={discard} loading={discarding} />
        <Button label="Keep draft" variant="quiet" onPress={() => setConfirm(false)} />
      </Sheet>
    </Screen>
  );
}

export function useRepairDraft(context: RepairContext, initial: FixForm, restored: Restored | null) {
  const { user } = useSignedIn();
  const { store } = useData();
  const [draft, setDraft] = useState<RepairDraft>(restored ?? { form: initial, after: null });
  const [status, setStatus] = useState<'clean' | 'saving' | 'saved' | 'failed'>(restored ? 'saved' : 'clean');
  const latest = useRef(0);
  const exit = useDraftExit(draft, status, () => setStatus('clean'));

  function update(next: RepairDraft) {
    exit.keep();
    setDraft(next);
    setStatus('saving');
    const revision = ++latest.current;
    // LocalStore serializes these writes with the final outbox transaction.
    void writeRepairDraft(store, user.id, context, next).catch(() => false).then(ok => {
      if (revision === latest.current) setStatus(ok ? 'saved' : 'failed');
    });
  }

  return {
    ...draft,
    changeForm: (form: FixForm) => update({ form, after: draft.after }),
    changeAfter: (after: number | null) => update({ form: draft.form, after }),
    status, exit,
    retry: () => { if (status === 'failed') update(draft); },
  };
}
