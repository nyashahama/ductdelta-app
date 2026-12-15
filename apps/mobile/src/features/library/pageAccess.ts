import type { QueryClient } from '@tanstack/react-query';

import type { LibrarySearch } from '@/api/schemas';

/** The page viewer can receive a refusal while an older search is still
 * in flight. Keep other results in order, including on a return via Back. */
export function availableMatches(result: LibrarySearch, refused: ReadonlySet<string>): LibrarySearch {
  if (!refused.size) return result;
  const allowed = ({ page_id }: { page_id: string }) => !refused.has(page_id);
  const codes = result.fault_codes.filter(allowed);
  const parts = result.parts.filter(allowed);
  const hits = result.hits.filter(allowed);
  if (codes.length === result.fault_codes.length && parts.length === result.parts.length && hits.length === result.hits.length) {
    return result;
  }
  return { ...result, fault_codes: codes, parts, hits };
}

export function removePageMatches(client: QueryClient, id: string) {
  const refused = new Set([id]);
  for (const [key, result] of client.getQueriesData<LibrarySearch>({ queryKey: ['library'] })) {
    if (!result) continue;
    const remaining = availableMatches(result, refused);
    if (remaining !== result) {
      client.setQueryData(key, remaining, { updatedAt: client.getQueryState(key)?.dataUpdatedAt });
      void client.invalidateQueries({ queryKey: key, exact: true, refetchType: 'none' });
    }
  }
  // Disabled offline queries keep their old data after invalidation.
  // Read them again from SQLite after deletion, including page neighbours.
  for (const key of ['library-saved', 'library-offline', 'page-is-saved']) {
    void client.resetQueries({ queryKey: [key] });
  }
}
