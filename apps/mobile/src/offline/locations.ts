import type { Asset, Site } from '@/api/schemas';

import type { SqlDatabase } from './database';

/** A site changes independently of the unit and the job. Use only the
 * signed-in account's existing copies, so revoking a visit removes its copy
 * without maintaining another directory of customer addresses.
 */
type Locations = { byId: Map<string, Site>; savedAt: string };

export async function savedLocations(db: SqlDatabase): Promise<Locations> {
  const records = await db.getAllAsync<Site & { saved_at: string }>(`
    WITH units(data, saved_at) AS (
      SELECT payload_json, updated_at FROM cached_assets
      UNION ALL
      SELECT json_extract(payload_json, '$.asset'), updated_at FROM cached_jobs
      UNION ALL
      SELECT item.value, json_extract(dir.value, '$.savedAt') FROM sync_meta AS dir, json_each(dir.value, '$.payload.items') AS item
        WHERE dir.key = 'doc:assets'
    )
    SELECT json_extract(data, '$.site_id') AS id,
           json_extract(data, '$.site_name') AS name,
           json_extract(data, '$.site_address') AS address,
           json_extract(data, '$.site_version') AS version, saved_at
      FROM units WHERE json_extract(data, '$.site_version') IS NOT NULL
    UNION ALL
    SELECT json_extract(item.value, '$.id'), json_extract(item.value, '$.name'),
           json_extract(item.value, '$.address'), json_extract(item.value, '$.version'), json_extract(dir.value, '$.savedAt')
      FROM sync_meta AS dir, json_each(dir.value, '$.payload.items') AS item
      WHERE dir.key = 'doc:sites' ORDER BY saved_at DESC`, []);
  const byId = new Map<string, Site>();
  for (const { id, name, version, address } of records) {
    if (id && name && version > (byId.get(id)?.version ?? 0)) byId.set(id, { id, name, version, address });
  }
  return { byId, savedAt: records[0]?.saved_at ?? '' };
}

export function withLatestSite<T extends Asset>(unit: T, sites: Locations): T {
  const site = sites.byId.get(unit.site_id);
  if (!site || site.version <= (unit.site_version ?? 0)) return unit;
  return { ...unit, site_name: site.name, site_address: site.address, site_version: site.version };
}
