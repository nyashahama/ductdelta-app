import { z } from 'zod';

import { ownedDraft } from '@/offline/ownedDraft';

export const savedMessage = z.object({
  id: z.string().uuid(),
  recipient: z.union([z.string().uuid(), z.literal('')]),
  text: z.string().max(2000),
});
export type MessageDraft = z.infer<typeof savedMessage>;

export const questionDraft = ownedDraft(savedMessage, 'lead-question');
export const replyDraft = ownedDraft(savedMessage, 'lead-reply');
