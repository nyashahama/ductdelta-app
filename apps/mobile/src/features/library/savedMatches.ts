import type { FaultCode, Part } from '@/api/schemas';
import type { SavedHit, SavedMatches } from '@/offline/cache';

export type SavedMatch =
  | { id: string; code: FaultCode }
  | { id: string; part: Part }
  | { id: string; hit: SavedHit; heading: boolean };

/** Append each batch in reading order. Moving later codes above pages the
 * technician has already read would shift the list while scrolling. */
export function savedMatches({ pages }: { pages: SavedMatches[] }): SavedMatch[] {
  const rows = new Map<string, SavedMatch>();
  for (const batch of pages) {
    for (const code of batch.faultCodes) {
      const id = 'code:' + code.id;
      rows.set(id, { id, code });
    }
    for (const part of batch.parts) {
      const id = 'part:' + part.id;
      rows.set(id, { id, part });
    }
    for (const hit of batch.pages) {
      if (!rows.has(hit.id)) {
        rows.set(hit.id, { id: hit.id, hit, heading: !!(batch.faultCodes.length || batch.parts.length) && hit === batch.pages[0] });
      }
    }
  }
  return [...rows.values()];
}
