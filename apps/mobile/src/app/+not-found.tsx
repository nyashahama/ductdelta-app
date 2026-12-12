import { RecordUnavailable } from '@/features/RecordUnavailable';

export default function UnknownLink() {
  return <RecordUnavailable topInset title="This link doesn’t work"
    message="Open Day to find your job, or ask for a new link." />;
}
