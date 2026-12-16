import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { describeError } from '@/api/errors';
import { uuidv7 } from '@/api/ids';
import { useSignedIn } from '@/auth/session';
import { DraftExitSheet } from '@/features/DraftExitSheet';
import { DraftRetry } from '@/features/DraftRetry';
import { StorageUnavailable } from '@/features/RecordUnavailable';
import { useDraftExit } from '@/features/useDraftExit';
import { useData } from '@/offline/DataProvider';
import { Banner, Button, Loading, SectionHeader, Text, TextField } from '@/ui';

import { questionDraft, replyDraft, type MessageDraft } from './drafts';
import { matchesDraft, type LeadRequest, type Recipient } from './receipts';

type Props = {
  id: string;
  kind: 'question' | 'reply';
  canEdit: boolean;
  recipients?: Recipient[];
  receipts?: LeadRequest[];
  send?: (draft: MessageDraft) => Promise<void>;
};

export function MessageEditor(props: Props) {
  const { store } = useData();
  const { user } = useSignedIn();
  const drafts = props.kind === 'question' ? questionDraft : replyDraft;
  const local = useQuery({
    queryKey: ['local-message', user.id, props.kind, props.id],
    queryFn: () => drafts.read(store, user.id, props.id),
    networkMode: 'always', staleTime: Infinity, retry: false, gcTime: 0,
  });
  if (local.isError) return <StorageUnavailable retry={() => void local.refetch()} />;
  if (local.isPending) return <Loading label="Checking message draft" />;
  return <Composer key={`${user.id}:${props.kind}:${props.id}`} {...props} initial={local.data} />;
}

function Composer({ id, kind, canEdit, recipients, receipts, send, initial }: Props & { initial: MessageDraft | null }) {
  const { user } = useSignedIn();
  const { store } = useData();
  const client = useQueryClient();
  const [draft, setDraft] = useState(initial);
  const latest = useRef(initial);
  const [status, setStatus] = useState<'saving' | 'failed' | 'saved'>('saved');
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [error, setError] = useState('');
  const writing = useRef(false);
  const exit = useDraftExit(draft ?? undefined, status, () => setStatus('saved'));
  const question = kind === 'question';
  const drafts = question ? questionDraft : replyDraft;
  const selected = recipients?.find(p => p.id === draft?.recipient);
  const delivered = !!draft && receipts?.some(r => question ? matchesDraft(draft, r)
    : id === draft.id && r.id === draft.id && r.reply === draft.text.trim());
  const ready = send && (!question || selected) && draft?.text.trim() && status === 'saved';

  // A lost POST response can be settled by the next authenticated read.
  // Neither reconnecting nor opening a draft ever sends a message.
  useEffect(() => {
    if (!delivered || !draft || busy || writing.current) return;
    let live = true;
    void drafts.remove(store, user.id, id, draft).then(() => {
      if (!live || latest.current !== draft) return;
      latest.current = null;
      setDraft(null);
      setError('');
      void client.invalidateQueries({ queryKey: ['drafts'] });
    }).catch(() => {
      if (live) setError('Delivered. The saved copy could not be removed from this phone.');
    });
    return () => { live = false; };
  }, [busy, client, delivered, draft, drafts, id, store, user.id]);

  function save(next: MessageDraft) {
    latest.current = next;
    setDraft(next);
    setError('');
    setDiscarding(false);
    setStatus('saving');
    void drafts.save(store, user.id, id, next).then(() => {
      if (latest.current === next) setStatus('saved');
    }).catch(() => {
      if (latest.current === next) setStatus('failed');
    });
  }

  function edit(change: Partial<Pick<MessageDraft, 'recipient' | 'text'>>) {
    if (!canEdit || writing.current || delivered) return;
    save({ recipient: '', text: '', ...latest.current, ...change, id: question ? uuidv7() : id });
  }

  async function finish(submit: boolean) {
    if (writing.current || !draft || draft !== latest.current || (submit && (!canEdit || !ready || !send || delivered))) return;
    writing.current = true;
    setBusy(true);
    setError('');
    let received = false;
    try {
      if (submit && send) {
        await send(draft);
        received = true;
      }
      await drafts.remove(store, user.id, id, draft);
      latest.current = null;
      setDraft(null);
      setDiscarding(false);
      void client.invalidateQueries({ queryKey: ['drafts'] });
    } catch (reason) {
      setError(received ? 'Delivered. The saved copy could not be removed from this phone.' : describeError(reason));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  if (delivered) return error ? <Banner tone="unverified">{error}</Banner> : null;
  if (!canEdit && !draft) return null;
  return <>
    {canEdit ? <>
      <TextField label={question ? 'Your question' : 'Your reply'} multiline value={draft?.text ?? ''}
        editable={!busy} maxLength={question ? 1000 : 2000} onChangeText={text => edit({ text })} />
      {recipients?.length ? <>
        <SectionHeader title="Choose a recipient" />
        {recipients.map(person => {
          const duplicate = recipients.some(p => p.id !== person.id && p.name === person.name && p.role === person.role);
          const role = person.role === 'admin' ? 'Administrator' : 'Lead';
          return <Button key={person.id} label={`${person.name} · ${role}${duplicate ? ' · ' + person.id.slice(-6) : ''}`}
            variant={selected === person ? 'secondary' : 'ghost'} selected={selected === person} disabled={busy}
            icon={selected === person ? 'check-circle-outline' : 'account-outline'}
            onPress={() => edit({ recipient: person.id })} />;
        })}
        {draft?.recipient && !selected ? <Banner tone="unverified">That recipient is no longer available. Choose someone else.</Banner> : null}
      </> : null}
    </> : <>
      <SectionHeader title="Unsent draft" />
      <Text selectable>{draft?.text}</Text>
      <Text tone="secondary">You can copy or discard this draft. It cannot be sent now.</Text>
    </>}
    {draft && status === 'failed' ? <DraftRetry retry={() => save(draft)} />
      : draft && canEdit ? <Text tone="secondary" variant="footnote">
        {status === 'saving' ? 'Saving draft…' : 'Draft saved on this phone'}
      </Text> : null}
    {error ? <Banner tone="danger">{error}</Banner> : null}
    {canEdit && send && (!question || selected) && <Button label={selected ? `Send to ${selected.name}` : 'Send reply'}
      testID="send-message" size="large" disabled={!ready || busy} loading={busy} onPress={() => void finish(true)} />}
    {draft && (discarding ? <>
      <Button label="Confirm discard" variant="danger" disabled={busy} onPress={() => void finish(false)} />
      <Button label="Keep draft" variant="quiet" onPress={() => setDiscarding(false)} />
    </> : <Button label="Discard draft" variant="quiet" disabled={busy} onPress={() => setDiscarding(true)} />)}
    <DraftExitSheet kind="message" exit={exit} />
  </>;
}
