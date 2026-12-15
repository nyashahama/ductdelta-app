import type { SqlDatabase } from './database';
import { savedLocations } from './locations';

export type ImageAllocation = { state: 'saved' | 'present' | 'retired' | 'full'; remove: string[] };

/** Cap on cached manual page images; least recently opened pages go first. */
export const pageImageBudgetBytes = 250 * 1024 * 1024;

export const pageBytes = 'SELECT COALESCE(SUM(image_bytes), 0) AS total FROM cached_pages WHERE local_image_uri IS NOT NULL';

async function assignedModels(db: SqlDatabase, userId: string): Promise<string[]> {
  const assigned = await db.getAllAsync<{ unit: string }>(`
    SELECT DISTINCT json_extract(payload_json, '$.asset_id') AS unit
    FROM cached_jobs WHERE json_extract(payload_json, '$.assigned_to') = ?
      AND json_extract(payload_json, '$.status') IN ('open', 'in_progress')
      AND json_type(payload_json, '$.asset_id') = 'text'`, [userId]);
  if (!assigned.length) return [];
  // A correction may live in a newer unit copy than the one on the job.
  const { units } = await savedLocations(db);
  const models = assigned.map(({ unit }) => units.get(unit)?.equipment_model_id);
  return [...new Set(models.filter((id): id is string => !!id))];
}

/**
 * Make room for an incoming scan, or trim an existing library. Never
 * discard files for an incoming scan that still could not fit afterward.
 * The caller holds the account's write transaction.
 */
export async function trimImages(
  db: SqlDatabase, userId: string, budget: number, keep: ReadonlySet<string>, incoming = 0,
): Promise<string[] | null> {
  if (incoming > budget) return null;
  const total = (await db.getFirstAsync<{ total: number }>(pageBytes, []))?.total ?? 0;
  let needed = total + incoming - budget;
  if (needed <= 0) return [];
  const models = await assignedModels(db, userId);
  const candidates = await db.getAllAsync<{ id: string; local_image_uri: string; image_bytes: number }>(`
    SELECT id, local_image_uri, image_bytes FROM cached_pages
    WHERE local_image_uri IS NOT NULL AND id NOT IN (
      SELECT page_id FROM cached_model_pages WHERE equipment_model_id IN (SELECT value FROM json_each(?))
    ) ORDER BY last_accessed_at ASC, id ASC`, [JSON.stringify(models)]);
  const evict = new Map<string, string>();
  for (const row of candidates) {
    if (keep.has(row.id)) continue;
    evict.set(row.id, row.local_image_uri);
    needed -= row.image_bytes;
    if (needed <= 0) break;
  }
  if (needed > 0 && incoming > 0) return null;
  if (evict.size) {
    await db.runAsync(`UPDATE cached_pages SET local_image_uri = NULL, image_bytes = 0
      WHERE id IN (SELECT value FROM json_each(?))`, [JSON.stringify([...evict.keys()])]);
  }
  return [...evict.values()];
}
