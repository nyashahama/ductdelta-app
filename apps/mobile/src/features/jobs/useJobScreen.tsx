import { useSignedIn } from '@/auth/session';
import { RecordUnavailable, StorageUnavailable } from '@/features/RecordUnavailable';
import { jobText } from '@/messages';
import { useOutboxRows } from '@/offline/useOutbox';
import { Loading } from '@/ui';

import { jobActions, jobView } from './jobView';
import { useJob } from './queries';

/** Resolve the same server and local state for every entry point, including deep links. */
export function useJobScreen(id: string, action?: 'start' | 'close' | 'identify') {
  const { user } = useSignedIn();
  const query = useJob(id);
  const outbox = useOutboxRows();
  const view = outbox.loaded && jobView(id, query.data, outbox.rows, query.error);
  const topInset = action === 'identify';
  if (outbox.failed) {
    return { query, blocked: <StorageUnavailable retry={outbox.retry} /> };
  }
  if (!view) {
    const loading = query.isPending || !outbox.loaded;
    return { query, blocked: loading ? <Loading label={jobText.loading} /> :
      <RecordUnavailable title={jobText.unavailable} error={query.error} topInset={topInset} retry={() => void query.refetch()} /> };
  }
  const actions = jobActions(view, user);
  if (action && !actions[action]) {
    const message = !actions.mine ? jobText.assigned :
      view.pendingCancel || view.pendingAbandon || view.pendingClose || view.pendingAsset || view.rejectedChange
        ? jobText.checkChanges
        : jobText.checkOptions;
    return { query, blocked: <RecordUnavailable title={jobText.checkJob} message={message} jobId={id} topInset={topInset} /> };
  }
  return { query, view, actions, rows: outbox.rows };
}
