import { router } from 'expo-router';

import { describeError, isOffline, retryableRead } from '@/api/errors';
import { Button, EmptyState, Screen } from '@/ui';

type Props = {
  title: string;
  message?: string;
  error?: unknown;
  retry?: () => void;
  jobId?: string;
  topInset?: boolean;
};

/** A deep link can be the first screen on the stack. Always leave a way back to work. */
export function RecordUnavailable({ title, message, error, retry, jobId, topInset = false }: Props) {
  const reason = isOffline(error)
    ? 'There is no saved copy on this phone. Reconnect and try again.'
    : describeError(error);
  return (
    <Screen topInset={topInset} testID="record-unavailable">
      <EmptyState icon={isOffline(error) ? 'cloud-off-outline' : 'clipboard-alert-outline'} title={title} message={message ?? reason} />
      {retry && retryableRead(error) && <Button label="Try again" icon="refresh" onPress={retry} testID="retry-record" />}
      {jobId && <Button label="View job" icon="briefcase-outline"
        onPress={() => router.dismissTo({ pathname: '/job/[id]', params: { id: jobId } })} />}
      <Button label="Back to Day" variant={jobId || (retry && retryableRead(error)) ? 'quiet' : 'primary'}
        onPress={() => router.dismissTo('/(tabs)')} testID="return-day" />
    </Screen>
  );
}

export function StorageUnavailable({ retry }: { retry: () => void }) {
  return <RecordUnavailable title="Could not read saved changes"
    message="Check the free space on this phone, then try again before making another change." retry={retry} topInset />;
}
