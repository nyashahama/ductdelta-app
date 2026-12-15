import type { Asset, Site } from '@/api/schemas';

import type { SqlDatabase } from './database';

type Locations = { byId: Map<string, Site>; units: Map<string, Asset>; savedAt: string };

export function newerUnit(unit: Asset, previous: Asset): boolean {
  if (unit.version !== previous.version) return unit.version > previous.version;
  return unit.site_id === previous.site_id && (unit.site_version ?? 0) > (previous.site_version ?? 0);
}

/**
 * A unit can move, and each site changes independently. Resolve the
 * equipment revision first, then the site revision at that location.
 * Read only existing, account-scoped copies so revoking a visit removes
 * its copy without leaving another directory of customer addresses.
 */
export async function savedLocations(db: SqlDatabase, unitId?: string): Promise<Locations> {
  const records = await db.getAllAsync<{ data: string; saved_at: string; site: number }>(`
    WITH copies(data, saved_at, site) AS (
      SELECT json_remove(payload_json, '$.history'), updated_at, 0
        FROM cached_assets
      UNION ALL
      SELECT json_extract(payload_json, '$.asset'), updated_at, 0 FROM cached_jobs
        WHERE json_type(payload_json, '$.asset') = 'object'
          AND (json_extract(payload_json, '$.asset_id') IS NULL
            OR json_extract(payload_json, '$.asset_id') = json_extract(payload_json, '$.asset.id'))
      UNION ALL
      SELECT item.value, json_extract(dir.value, '$.savedAt'), dir.key = 'doc:sites'
        FROM sync_meta AS dir, json_each(dir.value, '$.payload.items') AS item
        WHERE dir.key IN ('doc:assets', 'doc:sites')
    )
    SELECT data, saved_at, site FROM copies
      WHERE ? IS NULL OR (CASE WHEN site THEN json_extract(data, '$.id') ELSE json_extract(data, '$.site_id') END) IN (
        SELECT json_extract(data, '$.site_id') FROM copies WHERE NOT site AND json_extract(data, '$.id') = ?
      )
      ORDER BY saved_at DESC`, [unitId ?? null, unitId ?? null]);
  const byId = new Map<string, Site>();
  const units = new Map<string, Asset>();
  for (const row of records) {
    if (row.site) {
      const site = JSON.parse(row.data) as Site;
      if (site.version > (byId.get(site.id)?.version ?? 0)) byId.set(site.id, site);
      continue;
    }
    const unit = JSON.parse(row.data) as Asset;
    const previous = units.get(unit.id);
    if (!previous || newerUnit(unit, previous)) units.set(unit.id, unit);
    const { site_id: id, site_name: name, site_address: address, site_version: version } = unit;
    if (id && name && version && version > (byId.get(id)?.version ?? 0)) byId.set(id, { id, name, version, address });
  }
  return { byId, units, savedAt: records[0]?.saved_at ?? '' };
}

export function currentUnit(original: Asset, locations: Locations): Asset {
  const saved = locations.units.get(original.id);
  const unit = saved && newerUnit(saved, original) ? saved : original;
  const site = locations.byId.get(unit.site_id);
  if (!site || site.version <= (unit.site_version ?? 0)) return unit;
  return { ...unit, site_name: site.name, site_address: site.address, site_version: site.version };
}
