import { useSignedIn } from '@/auth/session';
import { RecordUnavailable, StorageUnavailable } from '@/features/RecordUnavailable';
import { jobText } from '@/messages';
import { useOutboxRows } from '@/offline/useOutbox';
import { Loading } from '@/ui';

import { jobActions, jobView } from './jobView';
import { useJob } from './queries';

/** Resolve the same server and local state for every entry point, including deep links. */
export function useJobScreen(id: string, action?: 'start' | 'close' | 'identify', reviewUnit?: string | null) {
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
  // A refresh may discover the visit while the technician is still writing.
  // Only the original unit and an otherwise writable job permit review.
  const session = view.job.session;
  const reviewIssue = action === 'start' && !!reviewUnit && view.job.asset_id === reviewUnit &&
    actions.open && !view.local && !view.pendingAsset && session?.job_id === id &&
    (session.status === 'active' || session.status === 'concluded');
  if (action && !actions[action] && !reviewIssue) {
    const message = !actions.mine ? jobText.assigned :
      view.pendingCancel || view.pendingAbandon || view.pendingClose || view.pendingAsset || view.rejectedChange
        ? jobText.checkChanges
        : jobText.checkOptions;
    return { query, blocked: <RecordUnavailable title={jobText.checkJob} message={message} jobId={id} topInset={topInset} /> };
  }
  return { query, view, actions, rows: outbox.rows };
}
