import { RecordUnavailable } from '@/features/RecordUnavailable';
import { navigationText } from '@/messages';

export default function UnknownLink() {
  return <RecordUnavailable topInset title={navigationText.brokenLink}
    message={navigationText.findJob} />;
}
