import type { Asset } from '@/api/schemas';
import type { Cache } from '@/offline/cache';

type Unit = Pick<Asset, 'id' | 'equipment_model_id' | 'has_manuals'>;
type Manual = [model: string, asset: string];

/** A bundle names its model, but individual pages can belong to several
 * models. Request a single representative unit for each manual. */
export function dayManuals(units: readonly (Unit | null | undefined)[]): Manual[] {
  const models = new Map<string, string>();
  for (const unit of units) {
    if (unit?.equipment_model_id && unit.has_manuals && !models.has(unit.equipment_model_id)) {
      models.set(unit.equipment_model_id, unit.id);
    }
  }
  return Array.from(models);
}

/** The API allows two requests per second. Leave capacity for interactive
 * work. At most one background bundle (including its scans) runs at a time. */
export async function loadDayManuals(
  plan: Manual[],
  signal: AbortSignal,
  saved: (model: string) => Promise<boolean>,
  load: (model: string, asset: string) => Promise<boolean | 'paused'>,
): Promise<boolean> {
  let complete = true;
  let next = 0;
  for (const [model, asset] of plan) {
    if (signal.aborted) return false;
    const delay = Math.min(1000, next - Date.now());
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    if (signal.aborted) return false;
    if (await saved(model)) continue;
    if (signal.aborted) return false;
    next = Date.now() + 1000;
    const result = await load(model, asset).catch(() => false);
    // Finish the incomplete list now. A pending query could swallow the next
    // focus event and skip the first unit when the technician returns.
    if (result === 'paused') return false;
    if (!result) complete = false;
  }
  return complete && !signal.aborted;
}

// A page can outlive its scan after the OS clears cache storage. Count only
// scans still present and never imply that every page of a manual was saved.
export async function savedCoverage(
  cache: Pick<Cache, 'listSavedPages' | 'pagesWithoutImages'>,
  model: string,
  images: () => ReadonlySet<string> | null,
) {
  const pages = await cache.listSavedPages(model);
  if (!pages.length) return 'none';
  const candidates = pages.filter(page => page.has_scan).map(page => page.id);
  if (!candidates.length) return 'text';
  // Take the file snapshot under the cache write lock. A scan downloaded
  // between the two reads must not be removed as missing.
  let files: ReadonlySet<string> | null | undefined;
  const missing = await cache.pagesWithoutImages(candidates, uri => {
    if (files === undefined) files = images();
    return files?.has(uri) ?? true;
  });
  if (!files) return 'text';
  const count = candidates.length - missing.length;
  return count === 0 ? 'text' : count === pages.length ? 'scans' : 'partial';
}
