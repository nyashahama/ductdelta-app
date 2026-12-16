import { useQuery } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';

import { getSession } from '@/api/endpoints';
import { useApi, useSignedIn } from '@/auth/session';
import { deriveSession } from '@/features/session/model';
import { Citations, SafetyNote } from '@/features/session/StepCardView';
import { StepHistory } from '@/features/session/StepHistory';
import { visitEvidence } from '@/features/session/visitEvidence';
import { VisitIssue, VisitNotes } from '@/features/session/VisitNotes';
import { VisitGallery } from '@/features/session/VisitPhoto';
import { Banner, Button, Loading, SectionHeader, Text } from '@/ui';

import type { LeadRequest } from './receipts';

/** A lead gets read-only synced evidence. Never join the technician’s
 * live stream or put another person's visit in the phone's work cache. */
export function VisitContext({ row }: { row: LeadRequest }) {
  const { user } = useSignedIn();
  const api = useApi();
  const query = useQuery({
    queryKey: ['lead-context', user.id, row.id, row.session_id],
    queryFn: ({ signal }) => getSession(api, row.session_id, signal),
    enabled: useIsFocused(), retry: false, staleTime: 0, gcTime: 0,
  });
  if (query.isPending) return <Loading label="Checking visit evidence" />;
  const log = query.data;
  if (query.isError || !log || log.id !== row.session_id || log.job_id !== row.job_id) {
    return <Banner tone="unverified" title="Visit evidence unavailable"
      action={<Button label="Retry evidence" variant="ghost" onPress={() => void query.refetch()} />}>
      Check with the technician before advising on this unit.
    </Banner>;
  }
  const view = deriveSession(log.events, log.status);
  const card = view.card;
  return <VisitGallery sessionId={row.session_id}>
    <SectionHeader title="Synced visit" />
    {card ? <SafetyNote card={card} /> : null}
    {view.symptom ? <VisitIssue text={view.symptom} /> : null}
    {card ? <>
      <Text variant="bodyStrong">{card.title}</Text>
      <Text>{card.instruction}</Text>
      {!card.escalation && <Citations card={card} compact />}
    </> : null}
    <StepHistory steps={view.steps} />
    <VisitNotes entries={visitEvidence(log.events, view)} />
    <Button variant="quiet" icon="refresh" loading={query.isFetching} label="Refresh evidence" onPress={() => void query.refetch()} />
  </VisitGallery>;
}
