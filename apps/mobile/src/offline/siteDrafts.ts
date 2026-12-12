import { z } from 'zod';

import { draftPrefix } from './workOwner';

const siteChoice = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('existing'), version: z.number().int().positive().optional(), id: z.string().min(1), name: z.string().min(1), address: z.string().nullish() }),
  z.object({ kind: z.literal('new'), name: z.string().min(1), address: z.string().nullable() }),
]);

export const newJobDraftSchema = z.object({ id: z.string().uuid(), fault: z.string(), site: siteChoice.nullable() });
export type NewJobDraft = z.infer<typeof newJobDraftSchema>;
export const newJobDraftKey = (userId: string) => `${draftPrefix(userId)}new-job`;

export type SiteChoice = z.infer<typeof siteChoice>;
export const siteDraftKey = (userId: string, jobId = '') => `${draftPrefix(userId)}site:${jobId}`;

export function readSiteChoice(value: string): SiteChoice | null {
  try {
    const parsed = siteChoice.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
