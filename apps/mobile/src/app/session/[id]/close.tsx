import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { getFixDraft } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import type { FixRecordInput, JobDetail } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { ReportUnit } from '@/features/fix/ReportUnit';
import { EarlierRepair } from '@/features/fix/EarlierRepair';
import { CloseOut } from '@/features/fix/CloseOut';
import { lastRepairReading } from '@/features/fix/RepairEvidence';
import { emptyFix, fixFromAcceptedDraft } from '@/features/fix/fixForm';
import { queuedEvents } from '@/features/session/events';
import { deriveSession, type SessionView } from '@/features/session/model';
import { useVisitScreen } from '@/features/session/useVisitScreen';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, Icon, Loading, space, Text } from '@/ui';
import { Photo } from '@/ui/Photo';
import { equipmentName } from '@/ui/format';

export default function CloseSession() {
  const { id, manual: manualParam, priorJob } = useLocalSearchParams<{ id: string; manual?: string; priorJob?: string }>();
  const [submitting, setSubmitting] = useState(false);
  const { session, rows, job, blocked } = useVisitScreen(id, submitting ? 'receipt' : 'close');
  if (blocked || !session.data || !job.data) return blocked ?? <Loading label="Loading diagnosis" />;
  if (priorJob !== undefined) {
    return <EarlierRepair key={JSON.stringify([id, priorJob, job.data.asset_id])} job={job.data} jobId={priorJob} visitId={id} />;
  }
  const { events, status } = session.data;
  const view = deriveSession([...events, ...queuedEvents(rows, id, events)], status);
  const acceptedOnServer = events.some(e => e.kind === 'conclusion_accepted' && e.payload.card_seq === view.conclusion?.cardSeq);
  return <ReviewSession key={JSON.stringify([id, manualParam])} id={id} view={view} job={job.data} manualEntry={manualParam === '1'}
    acceptedOnServer={acceptedOnServer} setSubmitting={setSubmitting} />;
}

function ReviewSession({ id, view, job, manualEntry, acceptedOnServer, setSubmitting }: {
  id: string; view: SessionView; job: JobDetail; manualEntry: boolean;
  acceptedOnServer: boolean; setSubmitting: (value: boolean) => void;
}) {
  const api = useApi();
  const { engine } = useData();
  const online = useOnline();
  const [manual, setManual] = useState(manualEntry);
  const proposal = manual ? null : view.conclusion?.cardSeq ?? null;
  // Decide once on entry. Sync catching up must not replace an editable report
  // with a loading screen and a new draft while the technician is typing.
  const [draftFor] = useState(online && acceptedOnServer ? proposal : null);
  const requestDraft = view.accepted && draftFor !== null && draftFor === proposal;
  const draft = useQuery({
    queryKey: ['fix-draft', id, proposal],
    enabled: requestDraft,
    networkMode: 'always',
    queryFn: () => getFixDraft(api, id),
    staleTime: Infinity,
    retry: 0,
  });

  const evidence = lastRepairReading(view);
  const accepted = !manual && view.accepted;
  const unitRefrigerant = job.asset?.refrigerant ?? null;
  const unitName = equipmentName(job.asset);

  const suggestion = requestDraft ? draft.data : undefined;
  const initial = accepted && view.conclusion
    ? fixFromAcceptedDraft(view.conclusion, suggestion?.draft, unitRefrigerant)
    : emptyFix(unitRefrigerant);
  const intro = !accepted ? 'blank' : !suggestion ? 'conclusion' : suggestion.fallback ? 'fallback' : 'draft';

  async function submit(fix: FixRecordInput) {
    const mutation = uuidv7();
    setSubmitting(true);
    const outcome = await engine.submit({
      id: mutation,
      resourceId: id,
      method: 'POST',
      path: `/v1/sessions/${id}/close`,
      idempotencyKey: mutation,
      body: { fix_record: fix },
    }).catch((error: unknown) => {
      setSubmitting(false);
      throw error;
    });
    if (outcome.state === 'rejected') setSubmitting(false);
    return outcome;
  }

  return (
    <CloseOut
      context={{ kind: 'session', id, assetId: job.asset_id ?? null, proposal,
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
      serial={job.asset?.serial}
      defaultSymptom={view.symptom?.trim() || job.reported_fault}
      siteName={job.asset?.site_name}
      externalRef={job.external_ref}
      evidence={evidence}
      accepted={accepted}
      submitLabel="Close & save report"
      onSubmit={submit}
      intro={
        <View style={styles.intro}>
          <View style={styles.unit}>
            <Photo kind="unit" style={{ width: 52, height: 52, borderRadius: 14 }} />
            <View style={styles.flex}>
              <Text variant="title3">{job.asset?.site_name || unitName || 'This job'}</Text>
              <ReportUnit name={job.asset?.site_name ? unitName : null} serial={job.asset?.serial} order={job.external_ref} />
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
