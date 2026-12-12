import { recordUnavailable } from '@/api/errors';
import { useSignedIn } from '@/auth/session';
import { RecordUnavailable, StorageUnavailable } from '@/features/RecordUnavailable';
import { useOutboxRows } from '@/offline/useOutbox';
import { Loading } from '@/ui';

import { jobActions, jobView } from './jobView';
import { useJob } from './queries';

/** Resolve the same server and local state for every entry point, including deep links. */
export function useJobScreen(id: string, action?: 'start' | 'close' | 'identify') {
  const { user } = useSignedIn();
  const query = useJob(id);
  const outbox = useOutboxRows();
  const view = outbox.loaded && !recordUnavailable(query.error) && jobView(id, query.data, outbox.rows);
  const topInset = action === 'identify';
  if (outbox.failed) {
    return { query, blocked: <StorageUnavailable retry={outbox.retry} /> };
  }
  if (!view) {
    const loading = query.isPending || !outbox.loaded;
    return { query, blocked: loading ? <Loading label="Loading job" /> :
      <RecordUnavailable title="Job not available" error={query.error} topInset={topInset} retry={() => void query.refetch()} /> };
  }
  const actions = jobActions(view, user);
  if (action && !actions[action]) {
    const message = !actions.mine ? 'This visit is assigned to another technician.' :
      view.pendingCancel || view.pendingAbandon || view.pendingClose || view.pendingAsset || view.rejectedChange
        ? 'Check the saved changes on this job before continuing.'
        : 'Open the job to see its current status and available actions.';
    return { query, blocked: <RecordUnavailable title="Check this job" message={message} jobId={id} topInset={topInset} /> };
  }
  return { query, view, actions };
}
