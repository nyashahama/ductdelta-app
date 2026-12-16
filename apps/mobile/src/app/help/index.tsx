import { router } from 'expo-router';
import { useState } from 'react';

import { describeError } from '@/api/errors';
import { useSignedIn } from '@/auth/session';
import { useInbox } from '@/features/help/InboxLink';
import { RecordUnavailable } from '@/features/RecordUnavailable';
import { useOnline } from '@/offline/network';
import { Button, Card, EmptyState, Loading, Screen, Text } from '@/ui';
import { useWorkTime } from '@/ui/useWorkTime';

export default function LeadInbox() {
  const { user } = useSignedIn();
  const [offset, setOffset] = useState(0);
  const query = useInbox(offset);
  const online = useOnline();
  const { zonedDateTime } = useWorkTime();
  if (user.role !== 'lead' && user.role !== 'admin') {
    return <RecordUnavailable title="Lead access required" message="Only leads and administrators have an inbox." />;
  }
  if (!online || query.isError) {
    return <RecordUnavailable title="Inbox unavailable" message={online ? describeError(query.error) : 'Reconnect to check requests.'}
      error={query.error} retry={online ? () => void query.refetch() : undefined} />;
  }
  if (!query.data) return <Loading label="Checking lead requests" />;
  const { items, more } = query.data;
  return <Screen topInset={false} key={offset} scrollLabel="Requests for you">
    <Text variant="headline">Waiting for your reply</Text>
    <Text tone="secondary">Requests sent to you, oldest first. Acknowledge when you can take a look.</Text>
    {offset > 0 ? <Button label="Previous requests" variant="secondary" onPress={() => setOffset(offset - 50)} /> : null}
    {!items.length ? <EmptyState icon="inbox-outline" title={offset ? 'No more requests' : 'All caught up'}
      message={offset ? 'Go back to check the previous requests.' : 'New questions will appear here.'} /> : null}
    {items.map(r => {
      const visit = [r.reference, r.site, r.equipment, r.serial].filter(Boolean).join(' · ');
      const status = r.status === 'sent' ? 'New' : 'Acknowledged';
      return <Card key={r.id} style={{ gap: 6 }} onPress={() => router.push({ pathname: '/help/[id]', params: { id: r.id } })}
        accessibilityLabel={[status, r.requester_name, visit, r.question].filter(Boolean).join('. ')} testID={`request-${r.id}`}>
        <Text variant="footnote" tone="action">{status} · {zonedDateTime(r.requested_at)}</Text>
        <Text variant="headline">{r.requester_name}</Text>
        {visit ? <Text variant="subhead" tone="secondary">{visit}</Text> : null}
        <Text numberOfLines={4}>{r.question}</Text>
      </Card>;
    })}
    {more ? <Button label="Next requests" variant="secondary" onPress={() => setOffset(offset + 50)} /> : null}
    <Button label="Check for updates" variant="quiet" icon="refresh" loading={query.isFetching} onPress={() => void query.refetch()} />
  </Screen>;
}
