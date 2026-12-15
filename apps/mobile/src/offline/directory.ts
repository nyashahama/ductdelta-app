import type { Asset, Site } from '@/api/schemas';

import type { Cached } from './cache';
import type { SqlDatabase } from './database';
import { currentUnit, newerUnit, savedLocations } from './locations';

type Entry = Site | Asset;
type Directory<T> = { items: T[] };
type Stored<T> = { payload: Directory<T>; savedAt: string };

function latest<T extends Entry>(items: T[]): T[] {
  const result = new Map<string, T>();
  for (const item of items) {
    const current = result.get(item.id);
    if (!current || ('site_id' in item && 'site_id' in current ? newerUnit(item, current) : item.version > current.version)) {
      result.set(item.id, item);
    }
  }
  return [...result.values()];
}

/** Keep recently used search results in one bounded list, independent of the search terms. */
export async function remember(db: SqlDatabase, name: 'sites' | 'assets', items: Entry[]) {
  const saved = await directory<Entry>(db, name);
  const payload = { items: latest([...items, ...(saved?.items ?? [])]).slice(0, 200) };
  await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [
    `doc:${name}`, JSON.stringify({ payload, savedAt: new Date().toISOString() }),
  ]);
}

async function directory<T extends Entry>(db: SqlDatabase, name: 'sites' | 'assets'): Promise<Cached<Directory<T>> | null> {
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM sync_meta WHERE key = ?', [`doc:${name}`]);
  if (!row) return null;
  const { payload, savedAt } = JSON.parse(row.value) as Stored<T>;
  return { items: payload.items, _offline: { savedAt } };
}

function matches(query: string, fields: (string | null | undefined)[]) {
  const term = query.trim().toLowerCase();
  return !term || fields.some(value => value?.toLowerCase().includes(term));
}

export async function savedSites(db: SqlDatabase, term: string) {
  const { byId, savedAt } = await savedLocations(db);
  if (!byId.size) return directory<Site>(db, 'sites');
  const items = [...byId.values()].filter(site => matches(term, [site.name, site.address]));
  return { items, _offline: { savedAt } };
}

export async function savedAssets(db: SqlDatabase, term: string) {
  const saved = await savedLocations(db);
  if (!saved.units.size) return directory<Asset>(db, 'assets');
  const items = [...saved.units.values()].map(unit => currentUnit(unit, saved))
    .filter(a => matches(term, [a.site_name, a.site_address, `${a.manufacturer_text} ${a.model_text}`, a.serial]));
  return { items, _offline: { savedAt: saved.savedAt } };
}
