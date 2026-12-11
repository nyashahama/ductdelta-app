import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { getFixDraft } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import type { FixRecordInput } from '@/api/schemas';
import { useApi } from '@/auth/session';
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
import { equipmentName } from '@/ui/format';

export default function CloseSession() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { engine } = useData();
  const queryClient = useQueryClient();
  const online = useOnline();
  const { rows, loaded } = useOutboxRows();
  const session = useSessionQuery(id);
  const job = useJob(session.data?.job_id);
  const [manual, setManual] = useState(false);
  const draft = useQuery({
    queryKey: ['fix-draft', id],
    enabled: online && !manual,
    queryFn: () => getFixDraft(api, id),
    staleTime: Infinity,
    retry: 0,
  });

  if (!session.data || !loaded || (online && !manual && draft.isPending)) {
    return (
      <View style={styles.drafting}>
        <Loading label={session.data ? 'Drafting the fix record from your diagnosis…' : 'Loading diagnosis'} />
        {session.data ? <Button label="Write it myself" variant="quiet" onPress={() => setManual(true)} /> : null}
      </View>
    );
  }

  const events = [...session.data.events, ...queuedEvents(rows, id, session.data.events)];
  const view = deriveSession(events, session.data.status);
  const accepted = events.some((e) => e.kind === 'conclusion_accepted');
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
      initial={initial}
      symptom="hidden"
      unitName={unitName}
      siteName={job.data?.asset?.site_name}
      externalRef={job.data?.external_ref}
      evidence={lastRepairReading(view)}
      accepted={accepted}
      submitLabel="Close & save report"
      onSubmit={submit}
      intro={
        <View style={styles.intro}>
          <View style={styles.unit}>
            <Icon name="hvac" size={22} tint={color.action.primary} />
            <Text variant="headline" style={styles.flex}>
              {unitName ?? 'This job'}
            </Text>
          </View>
          {view.symptom ? (
            <Text variant="callout" tone="secondary">
              {`Symptom: ${view.symptom}`}
            </Text>
          ) : null}
          {intro === 'draft' ? (
            <Banner tone="verified" icon="creation" title="Drafted from your diagnosis">
              Check every line. You confirm what goes on record.
            </Banner>
          ) : null}
          {intro === 'fallback' ? (
            <Banner tone="unverified" title="The assistant could not draft this">
              Filled in from the accepted conclusion where possible. Check it carefully.
            </Banner>
          ) : null}
          {intro === 'conclusion' ? (
            <Banner tone="info" title="Filled in from the conclusion">
              Offline, so DuctDelta used the conclusion you saw. Check it before closing.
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
