import { useQueryClient } from '@tanstack/react-query';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { describeError, recordUnavailable } from '@/api/errors';
import { useApi, useSignedIn } from '@/auth/session';
import type { MessageDraft } from '@/features/help/drafts';
import { MessageEditor } from '@/features/help/MessageEditor';
import { cancelReceipt, pending, questionReceipt, type LeadRequest } from '@/features/help/receipts';
import { helpKey, statusLine, useSavedReplies, useVisitHelp } from '@/features/help/useVisitHelp';
import { useJob } from '@/features/jobs/queries';
import { useSessionQuery } from '@/features/session/useSessionLive';
import { useOnline } from '@/offline/network';
import { Banner, Button, Card, Loading, Screen, SectionHeader, Text } from '@/ui';
import { useWorkTime } from '@/ui/useWorkTime';

export default function VisitHelp() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useSignedIn();
  const api = useApi();
  const client = useQueryClient();
  const online = useOnline();
  const query = useVisitHelp(id);
  const log = useSessionQuery(id);
  const state = online && !query.isError ? query.data : undefined;
  const [latest, ...older] = state?.requests ?? [];
  const waiting = latest && pending(latest);
  const available = !!state?.active && !waiting;
  const visit = !recordUnavailable(log.error) && log.data?.id === id ? log.data : undefined;
  const job = useJob(visit?.job_id);
  const order = !recordUnavailable(job.error) && job.data?.id === visit?.job_id && job.data?.session?.id === id
    ? job.data : undefined;
  const unit = visit?.equipment_at_start ?? order?.asset;
  const location = [latest?.reference || order?.external_ref, latest?.site || order?.asset?.site_name].filter(Boolean).join(' · ');
  const model = latest?.equipment || [unit?.manufacturer_text, unit?.model_text].filter(Boolean).join(' ');
  const equipment = [model, latest?.serial || unit?.serial].filter(Boolean).join(' · ');

  async function update(receipt: LeadRequest) {
    const queryKey = helpKey(user.id, id);
    await client.cancelQueries({ queryKey });
    client.setQueryData<typeof query.data>(queryKey, previous => previous && {
      ...previous, requests: [receipt, ...previous.requests.filter(r => r.id !== receipt.id)],
    });
    void query.refetch();
  }

  async function ask(draft: MessageDraft) {
    try {
      const receipt = await api.post(`/v1/sessions/${id}/help`, {
        id: draft.id, recipient_id: draft.recipient, question: draft.text.trim(),
      }, questionReceipt(user.id, id, draft));
      await update(receipt);
    } catch (err) {
      void query.refetch();
      throw err;
    }
  }

  return <>
    <Stack.Screen options={{ title: 'Ask a lead' }} />
    <Screen topInset={false} scrollLabel="Lead requests">
      {location ? <Text variant="headline" selectable>{location}</Text> : null}
      {equipment ? <Text variant="subhead" tone="secondary" selectable>{equipment}</Text> : null}
      {!online ? <Banner tone="offline" title="Offline">Draft here. Reconnect to check for new replies, choose a lead and send.</Banner>
        : query.isError ? <Banner tone="unverified" title="Could not check requests">{describeError(query.error)}</Banner>
        : query.isPending ? <Loading label="Checking requests" /> : null}
      {!online && visit && !recordUnavailable(job.error) && !recordUnavailable(query.error)
        ? <SavedReplies session={id} job={visit.job_id} /> : null}
      {latest ? <Receipt row={latest} /> : null}
      {latest && waiting ? <Cancel key={latest.id} request={latest} update={update} refresh={() => void query.refetch()} /> : null}
      {state && !state.active ? <Text tone="secondary">This visit has ended. New questions are closed.</Text> : null}
      {available && state?.recipients.length === 0 ? <Banner tone="unverified" title="No lead available">
        Ask your office to add a lead or administrator. No one has been contacted.
      </Banner> : null}
      {available && state?.recipients.length ? <>
        {latest ? <SectionHeader title="Ask another question" /> : null}
        <Text>Send to one team member’s DuctDelta inbox. They can see this visit’s synced readings, notes and photos.</Text>
        <Text tone="secondary" variant="footnote">No call or text goes out. For urgent help, contact your team directly.</Text>
      </> : null}
      <MessageEditor kind="question" id={id} canEdit={available || !online}
        recipients={state?.recipients} receipts={state?.requests} send={available ? ask : undefined} />
      {online ? <Button label="Check for updates" variant="quiet" icon="refresh" loading={query.isFetching}
        onPress={() => void query.refetch()} /> : null}
      {older.length ? <SectionHeader title="Earlier requests" /> : null}
      {older.map(row => <Receipt key={row.id} row={row} />)}
    </Screen>
  </>;
}

function SavedReplies({ session, job }: { session: string; job: string }) {
  const { data } = useSavedReplies(session, job);
  const { zonedDateTime, syncTime } = useWorkTime();
  if (!data) return null;
  return <>
    <Text variant="smallStrong">Saved replies · {syncTime(Date.parse(data.savedAt))}</Text>
    {data.answers.map(row => <Card key={row.id} testID="saved-reply" style={{ gap: 8 }}>
      <Text selectable>{row.question}</Text>
      <Text variant="smallStrong" tone="action">{row.recipient_name}</Text>
      <Text variant="footnote" tone="secondary">{zonedDateTime(row.answered_at)}</Text>
      <Text selectable>{row.reply}</Text>
    </Card>)}
  </>;
}

function Receipt({ row }: { row: LeadRequest }) {
  const { zonedDateTime } = useWorkTime();
  return <Card testID="lead-receipt" style={{ gap: 8 }}>
    <Text variant="headline" accessibilityLiveRegion="polite">{statusLine(row)}</Text>
    <Text variant="footnote" tone="secondary">
      {row.status === 'sent' ? zonedDateTime(row.requested_at) : `To ${row.recipient_name} · ${zonedDateTime(row.requested_at)}`}
    </Text>
    <Text selectable>{row.question}</Text>
    {row.reply ? <>
      <Text variant="smallStrong" tone="action">{row.recipient_name} · {zonedDateTime(row.answered_at!)}</Text>
      <Text selectable>{row.reply}</Text>
    </> : pending(row) && <Text tone="secondary">
      {!row.recipient_active ? 'This person is no longer available. Cancel to choose another lead.'
        : row.status === 'sent' ? 'Waiting for acknowledgement in DuctDelta. For urgent help, call your team.'
          : 'Your lead has acknowledged this question. Waiting for a reply.'}
    </Text>}
  </Card>;
}

function Cancel({ request, update, refresh }: {
  request: LeadRequest; update: (row: LeadRequest) => Promise<void>; refresh: () => void;
}) {
  const api = useApi();
  const { user } = useSignedIn();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function cancel() {
    if (busy) return;
    setBusy(true);
    try {
      const path = `/v1/sessions/${request.session_id}/help/${request.id}/cancel`;
      await update(await api.post(path, {}, cancelReceipt(user.id, request.session_id, request.id)));
    } catch (err) {
      setError(describeError(err));
      refresh();
    } finally {
      setBusy(false);
    }
  }
  return confirm ? <>
    <Text>Remove this question from {request.recipient_name}’s inbox? The visit keeps the record.</Text>
    {error ? <Banner tone="danger">{error}</Banner> : null}
    <Button label="Confirm cancellation" variant="danger" loading={busy} onPress={() => void cancel()} />
    <Button label="Keep request" variant="quiet" disabled={busy} onPress={() => setConfirm(false)} />
  </> : <Button label="Cancel request" variant="ghost" onPress={() => setConfirm(true)} />;
}
