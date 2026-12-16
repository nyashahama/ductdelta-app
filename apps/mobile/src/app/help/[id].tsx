import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useIsFocused, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { describeError } from '@/api/errors';
import { useApi, useSignedIn } from '@/auth/session';
import { MessageEditor } from '@/features/help/MessageEditor';
import { assignedQuestion, pending, replyReceipt } from '@/features/help/receipts';
import { VisitContext } from '@/features/help/VisitContext';
import { RecordUnavailable } from '@/features/RecordUnavailable';
import { useOnline } from '@/offline/network';
import { Banner, Button, Card, Loading, Screen, Text } from '@/ui';
import { useWorkTime } from '@/ui/useWorkTime';

export default function LeadReply() {
  const { user } = useSignedIn();
  const { id } = useLocalSearchParams<{ id: string }>();
  if (user.role !== 'lead' && user.role !== 'admin') {
    return <RecordUnavailable title="Lead access required" message="Only the named lead can view this question." />;
  }
  return <Question key={id} id={id} />;
}

function Question({ id }: { id: string }) {
  const { user } = useSignedIn();
  const online = useOnline();
  const api = useApi();
  const client = useQueryClient();
  const { zonedDateTime } = useWorkTime();
  const [acknowledging, setAcknowledging] = useState(false);
  const [error, setError] = useState('');
  const queryKey = ['lead-request', user.id, id];
  const focused = useIsFocused();
  const query = useQuery({
    queryKey, enabled: online && focused, staleTime: 0, retry: false,
    queryFn: ({ signal }) => api.get(`/v1/help/${id}`, assignedQuestion(user.id, id), { signal }),
    refetchInterval: q => q.state.data && pending(q.state.data) ? 15000 : false,
  });
  const row = online && !query.isError ? query.data : undefined;

  async function respond(reply?: string) {
    if (!row || !pending(row) || acknowledging) throw new Error('Check the request again.');
    setError('');
    try {
      const action = reply ? { action: 'reply', reply: reply.trim() } : { action: 'acknowledge' };
      const receipt = await api.post(`/v1/help/${id}/respond`, action, replyReceipt(row, reply));
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, receipt);
    } catch (err) {
      void query.refetch();
      throw err;
    } finally {
      void client.invalidateQueries({ queryKey: ['lead-inbox', user.id] });
    }
  }

  async function acknowledge() {
    setAcknowledging(true);
    try {
      await respond();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setAcknowledging(false);
    }
  }

  return <Screen topInset={false} scrollLabel="Lead request">
    {!online ? <Banner tone="offline">Reconnect to check this question before replying.</Banner>
      : query.isError ? <Banner tone="unverified" title="Request unavailable">{describeError(query.error)}</Banner>
      : query.isPending ? <Loading label="Checking request" /> : null}
    {row ? <>
      <Text variant="title2">{row.requester_name}</Text>
      <Text tone="secondary" selectable>{[row.reference, row.site, row.equipment, row.serial].filter(Boolean).join(' · ')}</Text>
      <Card style={{ gap: 6 }}>
        <Text variant="footnote" tone="secondary">{zonedDateTime(row.requested_at)}</Text>
        <Text variant="bodyStrong" selectable>{row.question}</Text>
      </Card>
      {row.status === 'sent' ? <Button label="Acknowledge" variant="secondary" loading={acknowledging}
        onPress={() => void acknowledge()} /> : null}
      {row.status === 'acknowledged' ? <Text variant="bodyStrong" tone="action">Acknowledged</Text> : null}
      {row.status === 'answered' ? <Banner title="Reply sent" tone="verified"><Text selectable>{row.reply}</Text></Banner> : null}
      {row.status === 'cancelled' || row.status === 'ended'
        ? <Banner tone="info">{row.status === 'cancelled' ? 'The technician cancelled this question.' : 'This visit has ended.'}</Banner> : null}
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <VisitContext row={row} />
      {pending(row) ? <Text tone="secondary">Reply to {row.requester_name} in DuctDelta. Your reply stays separate from the service report.</Text> : null}
    </> : null}
    <MessageEditor id={id} kind="reply" canEdit={!!row && pending(row)} receipts={row ? [row] : []}
      send={row && pending(row) && !acknowledging ? draft => respond(draft.text) : undefined} />
    {online ? <Button label="Check for updates" variant="quiet" icon="refresh" loading={query.isFetching}
      onPress={() => void query.refetch()} /> : null}
  </Screen>;
}
