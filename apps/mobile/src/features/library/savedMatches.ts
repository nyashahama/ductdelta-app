import type { FaultCode } from '@/api/schemas';
import type { SavedHit } from '@/offline/cache';

type Batch = { faultCodes: FaultCode[]; pages: SavedHit[] };
export type SavedMatch = { id: string; code: FaultCode } | { id: string; hit: SavedHit; heading: boolean };

/** Append each batch in reading order. Moving later codes above pages the
 * technician has already read would shift the list while scrolling. */
export function savedMatches({ pages }: { pages: Batch[] }): SavedMatch[] {
  const rows = new Map<string, SavedMatch>();
  for (const batch of pages) {
    for (const code of batch.faultCodes) {
      const id = 'code:' + code.id;
      rows.set(id, { id, code });
    }
    for (const hit of batch.pages) {
      if (!rows.has(hit.id)) {
        rows.set(hit.id, { id: hit.id, hit, heading: !!batch.faultCodes.length && hit === batch.pages[0] });
      }
    }
  }
  return [...rows.values()];
}
