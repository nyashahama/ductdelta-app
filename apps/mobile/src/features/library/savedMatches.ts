import type { FaultCode, Part } from '@/api/schemas';
import type { SavedHit, SavedMatches } from '@/offline/cache';

export type SavedMatch =
  | { id: string; code: FaultCode }
  | { id: string; part: Part }
  | { id: string; hit: SavedHit; heading: boolean };

/** Append each batch in reading order. Moving later codes above pages the
 * technician has already read would shift the list while scrolling. */
export function savedMatches(pages: SavedMatches[], term: string): SavedMatch[] {
  const exact = term.toLowerCase();
  const rows = new Map<string, SavedMatch>();
  for (const batch of pages) {
    // A code's meaning may mention the part number the technician typed.
    // Keep those mentions below the exact identifiers in this batch.
    const mentions: SavedMatch[] = [];
    function add(identifier: string, row: SavedMatch) {
      if (identifier.toLowerCase() === exact) rows.set(row.id, row);
      else mentions.push(row);
    }
    for (const code of batch.faultCodes) add(code.code, { id: 'code:' + code.id, code });
    for (const part of batch.parts) add(part.part_number, { id: 'part:' + part.id, part });
    for (const row of mentions) rows.set(row.id, row);
    for (const hit of batch.pages) {
      if (!rows.has(hit.id)) {
        rows.set(hit.id, { id: hit.id, hit, heading: !!(batch.faultCodes.length || batch.parts.length) && hit === batch.pages[0] });
      }
    }
  }
  return [...rows.values()];
}
