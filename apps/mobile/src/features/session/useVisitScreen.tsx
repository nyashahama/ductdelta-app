import { recordUnavailable } from '@/api/errors';
import { useSignedIn } from '@/auth/session';
import { RecordUnavailable, StorageUnavailable } from '@/features/RecordUnavailable';
import { sessionRestriction } from '@/features/jobs/jobView';
import { useJob } from '@/features/jobs/queries';
import { useOutboxRows } from '@/offline/useOutbox';
import { Loading } from '@/ui';

import { useMissingStep, useSessionQuery } from './useSessionLive';

const messages = {
  assigned: 'This visit is assigned to another technician.',
  ended: 'This diagnosis has already ended. Open the job for the latest details.',
  pending: 'Check the saved changes on this job before continuing.',
  replaced: 'This job has a different diagnosis. Open the job to continue.',
};

export function useVisitScreen(id: string, mode: 'step' | 'close' | 'receipt') {
  const { user } = useSignedIn();
  const session = useSessionQuery(id);
  const job = useJob(session.data?.job_id);
  const { rows, loaded, failed, retry } = useOutboxRows();
  const data = { session, job, rows };
  const reason = job.data && session.data ? sessionRestriction(job.data, session.data, user, rows) : null;
  const missingStep = useMissingStep(session, reason || failed || !loaded ? null : job.data?.session);
  if (failed) return { ...data, blocked: <StorageUnavailable retry={retry} /> };
  if (recordUnavailable(session.error) || (!session.data && !session.isPending)) {
    return { ...data, blocked: <RecordUnavailable title="Diagnosis not available" error={session.error} retry={() => void session.refetch()} /> };
  }
  if (recordUnavailable(job.error) || (!job.data && !job.isPending)) {
    return { ...data, blocked: <RecordUnavailable title="Job not available" error={job.error} retry={() => void job.refetch()} /> };
  }
  if (!session.data || !job.data || !loaded) return { ...data, blocked: <Loading label="Loading diagnosis" /> };

  const finished = session.data.status === 'closed' || session.data.status === 'abandoned';
  // Allow the close request to finish and render its receipt after the local
  // queue or server updates the job. A fresh deep link never starts here.
  if (reason && mode !== 'receipt' && !(reason === 'ended' && finished && mode === 'step')) {
    return { ...data, blocked: <RecordUnavailable title="Check this visit" jobId={job.data.id} message={messages[reason]} /> };
  }
  if (missingStep && mode !== 'receipt') {
    if (session.isFetching) return { ...data, blocked: <Loading label="Opening the latest check" /> };
    return { ...data, blocked: <RecordUnavailable title="Newer check available" jobId={job.data.id}
      message="The saved instructions are out of date. Reconnect and try again to open the latest check."
      retry={() => void session.refetch()} /> };
  }
  return { ...data, blocked: null };
}
