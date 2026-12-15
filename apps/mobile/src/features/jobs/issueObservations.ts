import { uuidv7 } from '@/api/ids';
import type { TechEventInput } from '@/api/schemas';
import type { CapturedPhoto } from '@/features/capture/photo';
import type { AttachmentInput, MutationInput, Submission } from '@/offline/outbox';

/** Transfer all selected observations to the outbox in one local transaction.
 * None of them answers the current check or replaces the original symptom. */
export function issueObservations(
  sessionId: string, note: string, photos: CapturedPhoto[], uploaded: (photo: CapturedPhoto) => string | undefined,
): Submission {
  const entries: MutationInput[] = [];
  const at = new Date().toISOString();
  function append(event: TechEventInput, attachments?: AttachmentInput[]) {
    entries.push({
      id: event.id, method: 'POST', resourceId: sessionId, path: `/v1/sessions/${sessionId}/events`,
      body: { ...event, client_created_at: at }, attachments,
    });
  }
  if (note) append({ id: uuidv7(), kind: 'note', payload: { v: 1, text: note } });
  for (const photo of photos) {
    const key = uploaded(photo);
    append({ id: uuidv7(), kind: 'photo', payload: { v: 1, key: key ?? photo.localRef } }, [{ ...photo, uploadedKey: key }]);
  }
  const last = entries.pop();
  if (!last) throw new Error('No observations to add');
  return { ...last, before: entries };
}
