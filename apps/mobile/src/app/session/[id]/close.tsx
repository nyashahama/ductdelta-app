import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { getFixDraft } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import type { FixRecordInput } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { RecordUnavailable, StorageUnavailable } from '@/features/RecordUnavailable';
import { CloseOut } from '@/features/fix/CloseOut';
import { lastRepairReading } from '@/features/fix/RepairEvidence';
import { emptyFix, fixFromDraft, rowKey, type FixForm } from '@/features/fix/fixForm';
import { useJob } from '@/features/jobs/queries';
import { queuedEvents } from '@/features/session/events';
import { deriveSession } from '@/features/session/model';
import { useSessionQuery } from '@/features/session/useSessionLive';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { useOutboxRows } from '@/offline/useOutbox';
import { Banner, Button, color, Icon, Loading, space, Text } from '@/ui';
import { Photo } from '@/ui/Photo';
import { equipmentName } from '@/ui/format';

export default function CloseSession() {
  const { id, manual: manualParam } = useLocalSearchParams<{ id: string; manual?: string }>();
  const api = useApi();
  const { engine } = useData();
  const queryClient = useQueryClient();
  const online = useOnline();
  const { rows, loaded, failed, retry } = useOutboxRows();
  const session = useSessionQuery(id);
  const job = useJob(session.data?.job_id);
  const [manual, setManual] = useState(manualParam === '1');
  const [startedOnline] = useState(online);
  const view = session.data && loaded
    ? deriveSession([...session.data.events, ...queuedEvents(rows, id, session.data.events)], session.data.status) : null;
  const proposal = manual ? null : view?.conclusion?.cardSeq ?? null;
  const requestDraft = !!view?.accepted && startedOnline && !manual;
  const draft = useQuery({
    queryKey: ['fix-draft', id, proposal],
    enabled: requestDraft,
    networkMode: 'always',
    queryFn: () => getFixDraft(api, id),
    staleTime: Infinity,
    retry: 0,
  });

  if (failed) return <StorageUnavailable retry={retry} />;
  if (!session.data && !session.isPending) {
    return <RecordUnavailable title="Diagnosis not available" error={session.error} retry={() => void session.refetch()} />;
  }
  if (!session.data || !view || job.isPending) return <Loading label="Loading diagnosis" />;
  if (!job.data) return <RecordUnavailable title="Job not available" error={job.error} retry={() => void job.refetch()} />;
  const evidence = lastRepairReading(view);
  const accepted = !manual && view.accepted;
  const unitRefrigerant = job.data?.asset?.refrigerant ?? null;
  const unitName = equipmentName(job.data?.asset);

  let initial: FixForm = emptyFix(unitRefrigerant);
  let intro: 'draft' | 'fallback' | 'conclusion' | 'blank' = 'blank';
  if (draft.data && !manual) {
    initial = fixFromDraft(draft.data.draft, unitRefrigerant);
    intro = draft.data.fallback ? 'fallback' : 'draft';
  } else if (view.conclusion && !manual) {
    initial = {
      ...emptyFix(unitRefrigerant),
      root_cause: view.conclusion.cause,
      action: view.conclusion.action,
      parts: (view.conclusion.parts ?? []).map((p) => ({ key: rowKey(), part_number: p.part_number, description: p.description, quantity: '1' })),
    };
    intro = 'conclusion';
  }

  async function submit(fix: FixRecordInput) {
    const mutation = uuidv7();
    const outcome = await engine.submit({
      id: mutation,
      resourceId: id,
      method: 'POST',
      path: `/v1/sessions/${id}/close`,
      idempotencyKey: mutation,
      body: { fix_record: fix },
    });
    if (outcome.state !== 'rejected') {
      void queryClient.invalidateQueries({ queryKey: ['session', id] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      if (session.data?.job_id) {
        void queryClient.invalidateQueries({ queryKey: ['job', session.data.job_id] });
      }
    }
    return outcome;
  }

  return (
    <CloseOut
      context={{ kind: 'session', id, assetId: job.data.asset_id ?? null, proposal,
        evidence: evidence && JSON.stringify([evidence.card.seq, evidence.quantity.value, evidence.quantity.unit]) }}
      loadingInitial={requestDraft && draft.isPending && (
        <View style={styles.drafting}>
          <Loading label="Drafting the fix record from your diagnosis…" />
          <Button label="Write it myself" variant="quiet" onPress={() => setManual(true)} />
        </View>
      )}
      initial={initial}
      symptom="hidden"
      unitName={unitName}
      siteName={job.data?.asset?.site_name}
      externalRef={job.data?.external_ref}
      evidence={evidence}
      accepted={accepted}
      submitLabel="Close & save report"
      onSubmit={submit}
      intro={
        <View style={styles.intro}>
          <View style={styles.unit}>
            <Photo kind="unit" style={{ width: 52, height: 52, borderRadius: 14 }} />
            <View style={styles.flex}>
              <Text variant="title3">{job.data?.asset?.site_name || unitName || 'This job'}</Text>
              {unitName && job.data?.asset?.site_name && <Text variant="subhead" tone="secondary">{unitName}</Text>}
            </View>
          </View>
          {view.symptom && <Text variant="callout" tone="secondary">{view.symptom}</Text>}
          {intro === 'draft' && <View style={styles.unit}>
            <Icon name="creation" size={19} tint={color.action.primary} />
            <Text variant="smallStrong" tone="action" style={styles.flex}>Drafted from your diagnosis. Check before saving.</Text>
          </View>}
          {intro === 'fallback' ? (
            <Banner tone="unverified" title="The assistant could not draft this">
              Filled in from the accepted conclusion where possible. Check it carefully.
            </Banner>
          ) : null}
          {intro === 'conclusion' ? (
            <Banner tone="info" title="Filled in from the conclusion">
              Review the cause and work completed before closing.
            </Banner>
          ) : null}
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  drafting: { flex: 1, backgroundColor: color.bg.canvas, alignItems: 'center', paddingBottom: space.huge },
  intro: { gap: space.md },
  unit: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  flex: { flex: 1 },
});
