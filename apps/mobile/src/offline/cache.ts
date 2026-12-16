/**
 * Offline read cache (design/17-mobile.md §3). Screens read through
 * `cachedRead`: the network answer when there is one, the last saved copy
 * when there is not.
 */
import { ApiError, NetworkError, retryableRead } from '@/api/errors';
import { AssetDetailSchema, JobDetailSchema, JobSchema, type Asset, type AssetDetail, type FaultCode, type JobDetail, type Page, type Part, type Site } from '@/api/schemas';

import { cacheOwnerKey, ownsData, type BindValue, type LocalStore, type SqlDatabase } from './database';
import { remember, savedAssets, savedSites } from './directory';
import { pageBytes, pageImageBudgetBytes, trimImages, type ImageAllocation } from './imageBudget';
import { currentUnit, savedLocations } from './locations';
import type { ListOrPage, RefusalLog } from './refusalLog';
import { newJobDraftKey, newJobDraftSchema, readSiteChoice, siteDraftKey, type NewJobDraft, type SiteChoice } from './siteDrafts';
import { latestUnitHistory } from './unitHistory';
import { unfinishedDrafts } from './unfinishedDrafts';

export const documentTables = { job: 'cached_jobs', asset: 'cached_assets', session: 'cached_sessions' } as const;
export type DocumentTable = typeof documentTables[keyof typeof documentTables];

export type Cached<T> = T & { readonly _offline?: { savedAt: string; partial?: boolean } };

export type SavedPageSummary = Pick<Page, 'id' | 'document_id' | 'document_title' | 'number' | 'kind'> & { has_scan: 0 | 1 };

export type SavedHit = Pick<Page, 'id' | 'document_title' | 'number'> & { snippet: string };
export type SavedMatches = { faultCodes: FaultCode[]; parts: Part[]; pages: SavedHit[]; next?: number };
type SearchWindow = { documentId?: string | null; offset?: number };
const matchLimit = 20;

export type JobPage = { items: JobDetail[]; next_cursor?: string | null };
export type VisitKey = readonly ['job' | 'session' | 'fix-record', string];
export type RecordKey = VisitKey | readonly ['asset', string];
export type RemovalKey = RecordKey | readonly ['replies', string];

export { cacheOwnerKey, pageImageBudgetBytes };

function currentSite(choice: Extract<SiteChoice, { kind: 'existing' }>, sites: Map<string, Site>) {
  const site = sites.get(choice.id);
  return site && site.version > (choice.version ?? 0) ? { ...choice, ...site } : choice;
}

async function readNewJobDraft(db: SqlDatabase, key: string): Promise<NewJobDraft | null> {
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM sync_meta WHERE key = ?', [key]);
  if (!row) return null;
  const draft = newJobDraftSchema.parse(JSON.parse(row.value));
  if (draft.site?.kind === 'existing') {
    draft.site = currentSite(draft.site, (await savedLocations(db)).byId);
  }
  return draft;
}

function containsText(term: string): string {
  return `%${term.replace(/[\\%_]/g, c => `\\${c}`)}%`;
}

export class Cache {
  private readonly activeManualReads = new Set<Set<string>>();

  constructor(private readonly store: LocalStore, readonly userId: string | null, readonly refusals?: RefusalLog) {}

  // Keep the owner check and read in the same store operation. A screen
  // can still have a promise outstanding when a different account signs in.
  private first<T>(sql: string, params: BindValue[] = []): Promise<T | null> {
    return this.store.write(async db => await ownsData(db, this.userId) ? db.getFirstAsync<T>(sql, params) : null);
  }

  private all<T>(sql: string, params: BindValue[] = []): Promise<T[]> {
    return this.store.write(async db => await ownsData(db, this.userId) ? db.getAllAsync<T>(sql, params) : []);
  }

  async put(table: DocumentTable, id: string, payload: unknown, current?: () => boolean): Promise<void> {
    await this.store.transaction(async (db) => {
      if (!await ownsData(db, this.userId) || current?.() === false) return;
      await db.runAsync(`INSERT OR REPLACE INTO ${table} (id, payload_json, updated_at) VALUES (?, ?, ?)`, [id, JSON.stringify(payload), new Date().toISOString()]);
      if (table === 'cached_assets') await db.runAsync('DELETE FROM sync_meta WHERE key = ?', [`refused-unit:${id}`]);
    });
  }

  async get<T>(table: DocumentTable, id: string): Promise<Cached<T> | null> {
    return this.store.write(async db => {
      if (!await ownsData(db, this.userId)) return null;
      const row = await db.getFirstAsync<{ payload_json: string; updated_at: string }>(
        `SELECT payload_json, updated_at FROM ${table} WHERE id = ?`, [id]);
      if (!row) return null;
      const payload = JSON.parse(row.payload_json) as T & { asset?: Asset };
      if (table === 'cached_jobs' && payload.asset?.site_id) {
        payload.asset = currentUnit(payload.asset, await savedLocations(db, payload.asset.id));
      }
      return { ...payload, _offline: { savedAt: row.updated_at } };
    });
  }

  /** A refused visit must not reappear from an older copy on the next
   * network failure. Keep unsent changes and any newer server receipt. */
  async forgetVisit([kind, id]: RemovalKey, startedAt: number): Promise<boolean> {
    const cutoff = new Date(startedAt).toISOString();
    return this.store.transaction(async db => {
      if (!await ownsData(db, this.userId)) return false;
      if (kind === 'fix-record' || kind === 'replies') {
        const key = `doc:${kind === 'fix-record' ? 'fix' : 'replies'}:${id}`;
        const newer = await db.getFirstAsync("SELECT 1 FROM sync_meta WHERE key = ? AND json_extract(value, '$.savedAt') > ?", [key, cutoff]);
        if (newer) return false;
        await db.runAsync('DELETE FROM sync_meta WHERE key = ?', [key]);
        return true;
      }
      const table = documentTables[kind];
      if (await db.getFirstAsync(`SELECT 1 FROM ${table} WHERE id = ? AND updated_at > ?`, [id, cutoff])) return false;
      await db.runAsync(`DELETE FROM ${table} WHERE id = ?`, [id]);
      if (kind === 'session') await db.runAsync('DELETE FROM sync_meta WHERE key = ?', [`doc:replies:${id}`]);
      if (kind === 'asset') {
        // A separately accessible job may still identify this unit. Do not
        // reconstruct its history until the unit itself is available again.
        await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [`refused-unit:${id}`, 'true']);
      }
      if (kind !== 'job') return true;
      await db.runAsync("DELETE FROM cached_sessions WHERE json_extract(payload_json, '$.job_id') = ?", [id]);
      await db.runAsync("DELETE FROM sync_meta WHERE (key GLOB 'doc:fix:*' OR key GLOB 'doc:replies:*') AND json_extract(value, '$.payload.job_id') = ?", [id]);
      const pages = await db.getAllAsync<{ key: string; value: string }>(`
        SELECT key, value FROM sync_meta AS page WHERE key GLOB 'doc:jobs:*'
        AND EXISTS (SELECT 1 FROM json_each(page.value, '$.payload.items') AS item WHERE json_extract(item.value, '$.id') = ?)
      `, [id]);
      for (const page of pages) {
        const saved = JSON.parse(page.value) as { payload: JobPage };
        saved.payload.items = saved.payload.items.filter(job => job.id !== id);
        await db.runAsync('UPDATE sync_meta SET value = ? WHERE key = ?', [JSON.stringify(saved), page.key]);
      }
      return true;
    });
  }

  async withLatestHistory(unit: AssetDetail, startedAt: string) {
    return this.store.write(async db => await ownsData(db, this.userId)
      ? latestUnitHistory(db, unit, startedAt) : unit);
  }

  /** A job carries enough information to identify the unit even if its
   * equipment screen was never opened while online. Mark that history as partial.
   */
  async savedUnit(id: string): Promise<Cached<AssetDetail> | null> {
    return this.store.write(async db => {
      if (!await ownsData(db, this.userId)) return null;
      const saved = await db.getFirstAsync<{ payload_json: string; updated_at: string }>(
        'SELECT payload_json, updated_at FROM cached_assets WHERE id = ?', [id]);
      if (saved) {
        const unit = AssetDetailSchema.parse(JSON.parse(saved.payload_json));
        if (unit.id !== id) return null;
        const { history } = await latestUnitHistory(db, unit, saved.updated_at);
        return { ...currentUnit(unit, await savedLocations(db, id)), history, _offline: { savedAt: saved.updated_at } };
      }

      if (await db.getFirstAsync('SELECT 1 FROM sync_meta WHERE key = ?', [`refused-unit:${id}`])) return null;
      const visits = await db.getAllAsync<{ payload_json: string; updated_at: string; cause: string | null; outcome: string | null }>(`
        SELECT j.payload_json, j.updated_at, json_extract(f.value, '$.payload.root_cause') AS cause,
          json_extract(f.value, '$.payload.outcome') AS outcome
        FROM cached_jobs j
        LEFT JOIN sync_meta f ON f.key = 'doc:fix:' || json_extract(j.payload_json, '$.fix_record_id')
        WHERE json_extract(j.payload_json, '$.asset_id') = ? AND json_extract(j.payload_json, '$.asset.id') = ?
        ORDER BY json_extract(j.payload_json, '$.opened_at') DESC`, [id, id]);
      let unit: Asset | null = null;
      let savedAt = '';
      const history = [];
      for (const row of visits) {
        const parsed = JobDetailSchema.safeParse(JSON.parse(row.payload_json));
        if (!parsed.success || !parsed.data.asset) continue;
        const { asset, id: job_id, opened_at, status, reported_fault } = parsed.data;
        if (!unit || asset.version > unit.version) {
          unit = asset;
          savedAt = row.updated_at;
        }
        history.push({
          job_id, job_version: parsed.data.version, opened_at, status, reported_fault, root_cause: row.cause, outcome: row.outcome,
          can_open_job: true, fix_record_id: parsed.data.fix_record_id,
        });
      }
      if (!unit) return null;
      const current = currentUnit(unit, await savedLocations(db, id));
      return { ...AssetDetailSchema.parse({ ...current, history }), _offline: { savedAt, partial: true } };
    });
  }

  /** Write all details and the compact list as one workday snapshot. Search
   * results have no page key but still give the phone usable visits. */
  async putJobPage(key: string | null, page: JobPage, startedAt: number, signal: AbortSignal) {
    return this.store.transaction(async db => {
      if (signal.aborted || !await ownsData(db, this.userId)) return null;
      const savedAt = new Date().toISOString();
      // Compare versions first. At equal versions keep a receipt saved
      // during the request, even if the response is still marked open.
      const newer = await db.getAllAsync<{ id: string; payload_json: string }>(`
        SELECT j.id, j.payload_json FROM json_each(?) AS item
        JOIN cached_jobs AS j ON j.id = json_extract(item.value, '$.id')
        WHERE (json_extract(j.payload_json, '$.version'), j.updated_at) > (json_extract(item.value, '$.version'), ?)
      `, [JSON.stringify(page.items), new Date(startedAt).toISOString()]);
      const keep = new Map(newer.map(row => [row.id, JSON.parse(row.payload_json) as JobDetail]));
      const fresh = page.items.filter(job => job.fix_record_ids !== undefined && !keep.has(job.id));
      if (fresh.length) {
        await db.runAsync(`INSERT OR REPLACE INTO cached_jobs (id, payload_json, updated_at)
          SELECT json_extract(value, '$.id'), value, ? FROM json_each(?)`, [savedAt, JSON.stringify(fresh)]);
      }
      const current = keep.size ? page.items.map(job => keep.get(job.id) ?? job) : page.items;
      if (key) {
        const items = current.map(job => JobSchema.parse(job));
        await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)',
          [`doc:${key}`, JSON.stringify({ payload: { ...page, items }, savedAt })]);
      }
      return { fresh, current };
    });
  }

  /** After accepting a refusal, leaving the screen must not cancel it. */
  private async removeSaved<T>(key: ListOrPage, remove: () => Promise<T>): Promise<T> {
    const finish = this.userId ? this.refusals?.remember(this.userId, key, Date.now()) : undefined;
    try {
      const result = await remove();
      finish?.();
      return result;
    } catch (error) {
      this.refusals?.onFailure();
      throw error;
    }
  }

  /** Losing access to one queue invalidates all its cursors, not the
   * technician's other scope, independently opened visits or unsent work. */
  async forgetJobPages(scope: 'me' | 'anyone') {
    const key = `doc:jobs:${scope}`;
    await this.removeSaved(['workday', scope], () => this.store.write(async db => {
      if (await ownsData(db, this.userId)) {
        await db.runAsync('DELETE FROM sync_meta WHERE key = ? OR key GLOB ?', [key, `${key}:*`]);
      }
    }));
  }

  async savedJobPage(key: string): Promise<Cached<JobPage> | null> {
    return this.store.write(async db => {
      if (!await ownsData(db, this.userId)) return null;
      const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM sync_meta WHERE key = ?', [`doc:${key}`]);
      if (!row) return null;
      const { payload, savedAt } = JSON.parse(row.value) as { payload: JobPage; savedAt: string };
      const records = await db.getAllAsync<{ payload_json: string }>(
        'SELECT payload_json FROM cached_jobs WHERE id IN (SELECT value FROM json_each(?))',
        [JSON.stringify(payload.items.map(job => job.id))],
      );
      const sites = await savedLocations(db);
      const details = new Map(records.map(row => {
        const job = JobDetailSchema.parse(JSON.parse(row.payload_json));
        if (job.asset) job.asset = currentUnit(job.asset, sites);
        return [job.id, job] as const;
      }));
      const items = payload.items.map(job => {
        const full = details.get(job.id);
        return full && full.version >= job.version ? full : job;
      });
      // Team and History reads may have a newer assignment than this cursor.
      const personal = key === 'jobs:me' || key.startsWith('jobs:me:');
      const scoped = personal ? items.filter(job => !job.assigned_to || job.assigned_to === this.userId) : items;
      return { ...payload, items: scoped, _offline: { savedAt } };
    });
  }

  /** A late response cannot restore a visit that has been removed. */
  async putReplies(session: string, job: string, replies: object[], signal: AbortSignal) {
    await this.store.transaction(async db => {
      if (!await ownsData(db, this.userId) || signal.aborted) return;
      const key = `doc:replies:${session}`;
      if (!replies.length) {
        await db.runAsync('DELETE FROM sync_meta WHERE key = ?', [key]);
        return;
      }
      const value = { payload: { job_id: job, replies }, savedAt: new Date().toISOString() };
      await db.runAsync(`INSERT OR REPLACE INTO sync_meta (key, value)
        SELECT ?, ? FROM cached_sessions WHERE id = ? AND json_extract(payload_json, '$.job_id') = ?`,
      [key, JSON.stringify(value), session, job]);
    });
  }

  /** Saves a whole response (a list page, say) under one key. */
  async putDoc(key: string, payload: object, current?: () => boolean): Promise<void> {
    await this.store.transaction(async (db) => {
      if (!await ownsData(db, this.userId) || current?.() === false) return;
      await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [`doc:${key}`, JSON.stringify({ payload, savedAt: new Date().toISOString() })]);
    });
  }

  async getDoc<T extends object>(key: string): Promise<Cached<T> | null> {
    const stored = await this.getMeta<{ payload: T; savedAt: string }>(`doc:${key}`);
    return stored ? { ...stored.payload, _offline: { savedAt: stored.savedAt } } : null;
  }

  /** Resolve report availability in one read, without loading every repair. */
  async savedReports(unit?: string): Promise<Map<string, string>> {
    const rows = await this.all<{ id: string; job_id: string }>(`
      SELECT json_extract(value, '$.payload.id') AS id, json_extract(value, '$.payload.job_id') AS job_id
      FROM sync_meta WHERE key GLOB 'doc:fix:*' AND key = 'doc:fix:' || json_extract(value, '$.payload.id')
        AND json_type(value, '$.payload.job_id') = 'text'
        AND (? IS NULL OR json_extract(value, '$.payload.asset_id') = ?)`, [unit ?? null, unit ?? null]);
    return new Map(rows.map(row => [row.id, row.job_id]));
  }

  async savedUnitLinks(unit: string) {
    const jobs = await this.all<{ id: string }>(
      `SELECT id FROM cached_jobs WHERE json_extract(payload_json, '$.asset_id') = ?
       AND json_extract(payload_json, '$.id') = id`, [unit]);
    return { jobs: new Set(jobs.map(job => job.id)), reports: await this.savedReports(unit) };
  }

  async putMeta(key: string, value: unknown): Promise<void> {
    await this.store.write((db) => db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [key, JSON.stringify(value)]));
  }

  async getMeta<T>(key: string): Promise<T | null> {
    // Startup needs the current owner before it can unlock any records.
    const row = await this.store.write(async db => {
      if (key !== cacheOwnerKey && !await ownsData(db, this.userId)) return null;
      return db.getFirstAsync<{ value: string }>('SELECT value FROM sync_meta WHERE key = ?', [key]);
    });
    return row ? (JSON.parse(row.value) as T) : null;
  }

  async newJobDraft(): Promise<NewJobDraft | null> {
    return this.store.write(async db => {
      if (!this.userId || !await ownsData(db, this.userId)) return null;
      return readNewJobDraft(db, newJobDraftKey(this.userId));
    });
  }

  discardNewJobDraft(reviewed: NewJobDraft): Promise<
    { state: 'cleared' | 'unavailable' } | { state: 'changed'; draft: NewJobDraft }
  > {
    return this.store.transaction(async db => {
      if (!this.userId || !await ownsData(db, this.userId)) return { state: 'unavailable' };
      const key = newJobDraftKey(this.userId);
      const draft = await readNewJobDraft(db, key);
      // Compare the site and issue as displayed, including directory updates.
      if (draft && JSON.stringify(newJobDraftSchema.parse(draft)) !== JSON.stringify(newJobDraftSchema.parse(reviewed))) {
        return { state: 'changed', draft };
      }
      await db.runAsync('DELETE FROM sync_meta WHERE key = ?', [key]);
      return { state: 'cleared' };
    });
  }

  saveNewJobDraft(draft: NewJobDraft): Promise<boolean> {
    return this.store.write(async db => {
      if (!this.userId || !await ownsData(db, this.userId)) return false;
      const key = newJobDraftKey(this.userId);
      // A late change in a second form must not replace a different draft.
      if (!draft.site && !draft.fault.trim()) {
        await db.runAsync("DELETE FROM sync_meta WHERE key = ? AND json_extract(value, '$.id') = ?", [key, draft.id]);
        return true;
      }
      const result = await db.runAsync(`INSERT INTO sync_meta (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE json_extract(sync_meta.value, '$.id') = ?`,
      [key, JSON.stringify(draft), draft.id]);
      return result.changes === 1;
    });
  }

  siteDrafts(): Promise<Record<string, SiteChoice>> {
    return this.store.write(async db => {
      const sites: Record<string, SiteChoice> = {};
      if (!this.userId || !await ownsData(db, this.userId)) return sites;
      const prefix = siteDraftKey(this.userId);
      const rows = await db.getAllAsync<{ key: string; value: string }>('SELECT key, value FROM sync_meta WHERE key GLOB ?', [prefix + '*']);
      let saved: Awaited<ReturnType<typeof savedLocations>> | undefined;
      for (const row of rows) {
        let choice = readSiteChoice(row.value);
        if (!choice) continue;
        if (choice.kind === 'existing') {
          saved ??= await savedLocations(db);
          choice = currentSite(choice, saved.byId);
        }
        sites[row.key.slice(prefix.length)] = choice;
      }
      return sites;
    });
  }

  async rememberDirectory(name: 'sites' | 'assets', items: Site[] | Asset[]) {
    await this.store.transaction(async db => {
      if (await ownsData(db, this.userId)) await remember(db, name, items);
    });
  }

  savedSites(term: string) {
    return this.store.write(async db => await ownsData(db, this.userId) ? savedSites(db, term) : null);
  }

  savedAssets(term: string) {
    return this.store.write(async db => await ownsData(db, this.userId) ? savedAssets(db, term) : null);
  }

  /** Track refusals for searches and downloads already under way. A new
   * request can bring back a page the server makes available again. */
  async trackPageRefusals<T>(read: (refused: ReadonlySet<string>) => Promise<T>): Promise<T> {
    const refused = new Set<string>();
    this.activeManualReads.add(refused);
    try {
      return await read(refused);
    } finally {
      this.activeManualReads.delete(refused);
    }
  }

  /** Returns the image files retired by this refresh, or null after an account change. */
  async putLibrary(
    userId: string, equipmentModelId: string, pages: Page[], faultCodes: FaultCode[], parts: Part[] = [], expectedPages = pages.length,
  ): Promise<string[] | null> {
    const now = new Date().toISOString();
    return this.store.transaction(async (db) => {
      // A response can arrive after sign-out. Check ownership in the write transaction.
      if (userId !== this.userId || !await ownsData(db, userId)) return null;

      // Each response contains the full page and citation set for this model.
      await db.runAsync('DELETE FROM cached_model_pages WHERE equipment_model_id = ?', [equipmentModelId]);
      const pageIds = new Set([...pages.map((p) => p.id), ...faultCodes.map((c) => c.page_id)]);
      await db.runAsync('INSERT OR IGNORE INTO cached_model_pages SELECT ?, value FROM json_each(?)',
        [equipmentModelId, JSON.stringify([...pageIds])]);
      // Codes belong to a page, including when two models share that page.
      // Replace the full set, including codes removed from a revised page.
      await db.runAsync(`DELETE FROM cached_fault_codes
        WHERE page_id IN (SELECT page_id FROM cached_model_pages WHERE equipment_model_id = ?)
           OR page_id NOT IN (SELECT page_id FROM cached_model_pages)`, [equipmentModelId]);
      // Replace the complete part index of each refreshed page. Retiring
      // a page also removes its parts through the foreign key.
      await db.runAsync(`DELETE FROM cached_parts
        WHERE page_id IN (SELECT page_id FROM cached_model_pages WHERE equipment_model_id = ?)`, [equipmentModelId]);
      const retired = await db.getAllAsync<{ local_image_uri: string | null }>(
        'DELETE FROM cached_pages WHERE id NOT IN (SELECT page_id FROM cached_model_pages) RETURNING local_image_uri', []);
      // Bound native round trips without binding more than 900 parameters
      // or making another copy of a whole manual in memory.
      const batchSize = 100;
      for (let offset = 0; offset < pages.length; offset += batchSize) {
        const batch = pages.slice(offset, offset + batchSize);
        await db.runAsync(
          `INSERT INTO cached_pages (id, document_id, equipment_model_id, document_title, number, kind, text, warnings_json, last_accessed_at)
           VALUES ${batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
           ON CONFLICT (id) DO UPDATE SET text = excluded.text, warnings_json = excluded.warnings_json,
             document_title = excluded.document_title, kind = excluded.kind, number = excluded.number`,
          batch.flatMap(page => [page.id, page.document_id, equipmentModelId, page.document_title, page.number,
            page.kind, page.text, JSON.stringify(page.warnings), now]),
        );
      }
      for (let offset = 0; offset < parts.length; offset += batchSize) {
        const batch = parts.slice(offset, offset + batchSize);
        await db.runAsync(
          `INSERT INTO cached_parts (id, page_id, part_number, description)
           VALUES ${batch.map(() => '(?, ?, ?, ?)').join(', ')}`,
          batch.flatMap(part => [part.id, part.page_id, part.part_number, part.description]),
        );
      }
      for (let offset = 0; offset < faultCodes.length; offset += batchSize) {
        const batch = faultCodes.slice(offset, offset + batchSize);
        await db.runAsync(
          `INSERT OR REPLACE INTO cached_fault_codes (id, equipment_model_id, code, meaning, probable_causes_json, page_id, document_title, page_number)
           VALUES ${batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
          batch.flatMap(fc => [fc.id, equipmentModelId, fc.code, fc.meaning, JSON.stringify(fc.probable_causes),
            fc.page_id, fc.document_title, fc.page_number]),
        );
      }
      await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [
        `manual:${userId}:${equipmentModelId}`, JSON.stringify({ refreshed: Date.now(), count: expectedPages }),
      ]);
      return retired.flatMap(page => page.local_image_uri ? [page.local_image_uri] : []);
    });
  }

  /** Only automatic downloads may reuse a recent complete bundle. A null
   * file list denotes the text-only browser build. */
  async recentLibrary(model: string, listScans: () => ReadonlySet<string> | null, now = Date.now()): Promise<boolean> {
    const recent = await this.store.write(async db => {
      if (!this.userId || !await ownsData(db, this.userId)) return null;
      const meta = await db.getFirstAsync<{ refreshed: number; count: number }>(
        `SELECT json_extract(value, '$.refreshed') AS refreshed, json_extract(value, '$.count') AS count
         FROM sync_meta WHERE key = ? AND json_valid(value)`, [`manual:${this.userId}:${model}`]);
      if (!meta || !meta.count || !(now >= meta.refreshed && now - meta.refreshed < 300_000)) return null;
      const pages = await db.getAllAsync<{ local_image_uri: string | null }>(
        `SELECT p.local_image_uri FROM cached_model_pages m JOIN cached_pages p ON m.page_id = p.id
         WHERE m.equipment_model_id = ?`, [model]);
      return pages.length === meta.count ? pages : null;
    });
    if (!recent) return false;
    const images = listScans();
    return !images || recent.every(p => p.local_image_uri && images.has(p.local_image_uri));
  }

  /** Of `ids`, the cached pages that have no image on the device yet. */
  async pagesWithoutImages(ids: string[], exists: (uri: string) => boolean): Promise<string[]> {
    if (!ids.length) return [];
    return this.store.transaction(async db => {
      if (!await ownsData(db, this.userId)) return [];
      const missing = new Set<string>();
      // Split large manuals so the query fits SQLite's bind limit.
      for (let offset = 0; offset < ids.length; offset += 500) {
        const batch = ids.slice(offset, offset + 500);
        const rows = await db.getAllAsync<{ id: string; local_image_uri: string | null }>(
          `SELECT id, local_image_uri FROM cached_pages WHERE id IN (${batch.map(() => '?').join(', ')})`, batch);
        for (const row of rows) {
          if (row.local_image_uri && exists(row.local_image_uri)) continue;
          if (row.local_image_uri) {
            await db.runAsync('UPDATE cached_pages SET local_image_uri = NULL, image_bytes = 0 WHERE id = ?', [row.id]);
          }
          missing.add(row.id);
        }
      }
      return ids.filter(id => missing.has(id));
    });
  }

  /** Reserve space and record the completed scan in the same transaction.
   * Delete files returned in remove only after SQLite commits. */
  async setPageImage(id: string, uri: string, bytes: number, keep = new Set<string>()): Promise<ImageAllocation> {
    return this.store.transaction<ImageAllocation>(async db => {
      const retired: ImageAllocation = { state: 'retired', remove: [uri] };
      if (!this.userId || !await ownsData(db, this.userId) || !(bytes > 0)) return retired;
      const page = await db.getFirstAsync<{ local_image_uri: string | null }>(
        'SELECT local_image_uri FROM cached_pages WHERE id = ?', [id]);
      if (!page) return retired;
      if (page.local_image_uri) return { state: 'present', remove: page.local_image_uri === uri ? [] : [uri] };
      const remove = await trimImages(db, this.userId, pageImageBudgetBytes, keep, bytes);
      if (!remove) return { state: 'full', remove: [uri] };
      await db.runAsync('UPDATE cached_pages SET local_image_uri = ?, image_bytes = ? WHERE id = ?', [uri, bytes, id]);
      return { state: 'saved', remove };
    });
  }

  async pageImageBytes(): Promise<number> {
    const row = await this.first<{ total: number }>(pageBytes);
    return row?.total ?? 0;
  }

  /**
   * design/17-mobile.md §3: drops the least recently opened page images until
   * the total fits `budget`, sparing active assignments and the current download.
   * Returns the files to delete.
   */
  async evictPageImages(budget: number, keep: Set<string>): Promise<string[]> {
    return this.store.transaction(async (db) => {
      if (!this.userId || !await ownsData(db, this.userId)) return [];
      return await trimImages(db, this.userId, budget, keep) ?? [];
    });
  }

  /** A missing or denied source cannot stay in offline results or codes
   * even when more than one model referenced it. Keep unrelated pages. */
  async forgetPage(id: string): Promise<string[]> {
    for (const refused of this.activeManualReads) refused.add(id);
    return this.removeSaved(['page', id], () => this.store.transaction(async db => {
      if (!await ownsData(db, this.userId)) return [];
      await db.runAsync('DELETE FROM cached_fault_codes WHERE page_id = ?', [id]);
      await db.runAsync('DELETE FROM cached_model_pages WHERE page_id = ?', [id]);
      const row = await db.getFirstAsync<{ local_image_uri: string | null }>(
        'DELETE FROM cached_pages WHERE id = ? RETURNING local_image_uri', [id]);
      return row?.local_image_uri ? [row.local_image_uri] : [];
    }));
  }

  /** Only link exact neighbours in the same saved document, even when titles repeat. */
  savedPagePosition(id: string) {
    return this.first<{
      document_id: string; number: number; has_scan: 0 | 1; previous: string | null; next: string | null;
    }>(
      `SELECT p.document_id, p.number, p.local_image_uri IS NOT NULL AS has_scan,
         (SELECT id FROM cached_pages WHERE document_id = p.document_id AND number = p.number - 1) AS previous,
         (SELECT id FROM cached_pages WHERE document_id = p.document_id AND number = p.number + 1) AS next
       FROM cached_pages p WHERE p.id = ?`,
      [id],
    );
  }

  async page(id: string): Promise<(Omit<Page, 'image_url'> & { image_url: string | null }) | null> {
    const row = await this.first<{
      id: string;
      document_id: string;
      document_title: string;
      number: number;
      kind: Page['kind'];
      text: string;
      warnings_json: string;
      local_image_uri: string | null;
    }>('SELECT * FROM cached_pages WHERE id = ?', [id]);
    if (!row) {
      return null;
    }
    await this.store.write(async db => {
      if (await ownsData(db, this.userId)) await db.runAsync('UPDATE cached_pages SET last_accessed_at = ? WHERE id = ?', [new Date().toISOString(), id]);
    });
    return {
      id: row.id,
      document_id: row.document_id,
      document_title: row.document_title,
      number: row.number,
      kind: row.kind,
      text: row.text,
      warnings: JSON.parse(row.warnings_json) as string[],
      image_url: row.local_image_uri,
    };
  }

  /** A unit's full saved table, including codes on pages shared by multiple models. */
  savedFaultCodes(modelId: string): Promise<FaultCode[]> {
    return this.readFaultCodes(modelId, null);
  }

  private async readFaultCodes(
    modelId: string | null, term: string | null, kind: Page['kind'] | null = null,
    { documentId = null, offset = 0 }: SearchWindow = {},
  ): Promise<FaultCode[]> {
    const like = term === null ? null : containsText(term);
    const modelPages = 'SELECT page_id FROM cached_model_pages WHERE equipment_model_id = ?';
    const codes = await this.all<{
      id: string;
      code: string;
      meaning: string;
      probable_causes_json: string;
      page_id: string;
      document_id: string | null;
      document_title: string;
      page_number: number;
    }>(
      `SELECT c.*, p.document_id FROM cached_fault_codes c LEFT JOIN cached_pages p ON p.id = c.page_id
       WHERE (? IS NULL OR c.code LIKE ? ESCAPE '\\' OR c.meaning LIKE ? ESCAPE '\\')
       AND (? IS NULL OR c.page_id IN (${modelPages})) AND (? IS NULL OR p.kind = ?)
       AND (? IS NULL OR p.document_id = ?)
       ORDER BY (c.code = ? COLLATE NOCASE) DESC, c.code COLLATE NOCASE, c.page_number, c.id LIMIT ? OFFSET ?`,
      [like, like, like, modelId, modelId, kind, kind, documentId, documentId, term, term === null ? -1 : matchLimit + 1, offset],
    );
    return codes.map((c) => ({
      id: c.id,
      document_id: c.document_id ?? '',
      document_title: c.document_title,
      page_id: c.page_id,
      page_number: c.page_number,
      code: c.code,
      meaning: c.meaning,
      probable_causes: JSON.parse(c.probable_causes_json) as string[],
    }));
  }

  /** Page codes, parts and text independently so a long list in one
   * category never hides a match in another. */
  async searchOffline(
    q: string, modelId: string | null = null, kind: Page['kind'] | null = null, window: SearchWindow = {},
  ): Promise<SavedMatches> {
    const { documentId = null, offset = 0 } = window;
    const term = q.trim();
    if (!term) {
      return { faultCodes: [], parts: [], pages: [] };
    }
    const modelPages = 'SELECT page_id FROM cached_model_pages WHERE equipment_model_id = ?';
    const codes = await this.readFaultCodes(modelId, term, kind, window);
    const like = containsText(term);
    const parts = await this.all<Part>(
      `SELECT r.*, p.document_id, p.document_title, p.number AS page_number
       FROM cached_parts r JOIN cached_pages p ON p.id = r.page_id
       WHERE (r.part_number LIKE ? ESCAPE '\\' OR r.description LIKE ? ESCAPE '\\')
       AND (? IS NULL OR p.id IN (${modelPages})) AND (? IS NULL OR p.kind = ?)
       AND (? IS NULL OR p.document_id = ?)
       ORDER BY (r.part_number = ? COLLATE NOCASE) DESC, r.part_number COLLATE NOCASE,
         p.document_title, p.number, r.id LIMIT ? OFFSET ?`,
      [like, like, modelId, modelId, kind, kind, documentId, documentId, term, matchLimit + 1, offset],
    );
    const pages = await this.all<{ id: string; document_title: string; number: number; text: string }>(
      `SELECT id, document_title, number, text FROM cached_pages WHERE text LIKE ? ESCAPE '\\'
       AND (? IS NULL OR id IN (${modelPages})) AND (? IS NULL OR kind = ?)
       AND (? IS NULL OR document_id = ?)
       ORDER BY document_title, document_id, number, id LIMIT ? OFFSET ?`,
      [like, modelId, modelId, kind, kind, documentId, documentId, matchLimit + 1, offset],
    );
    return {
      next: codes.length > matchLimit || parts.length > matchLimit || pages.length > matchLimit ? offset + matchLimit : undefined,
      faultCodes: codes.slice(0, matchLimit),
      parts: parts.slice(0, matchLimit),
      pages: pages.slice(0, matchLimit).map((p) => ({ id: p.id, document_title: p.document_title, number: p.number, snippet: snippet(p.text, term) })),
    };
  }

  /** Lists the references available on this device, including text-only copies. */
  async listSavedPages(modelId: string | null = null): Promise<SavedPageSummary[]> {
    return this.all<SavedPageSummary>(
      `SELECT id, document_id, document_title, number, kind, local_image_uri IS NOT NULL AS has_scan FROM cached_pages
       WHERE ? IS NULL OR id IN (SELECT page_id FROM cached_model_pages WHERE equipment_model_id = ?)
       ORDER BY document_title, document_id, number`,
      [modelId, modelId],
    );
  }

  async pageCount(): Promise<number> {
    const row = await this.first<{ n: number }>('SELECT COUNT(*) AS n FROM cached_pages');
    return row?.n ?? 0;
  }

  async draftCount(): Promise<number> {
    if (!this.userId) return 0;
    const { sql, params } = unfinishedDrafts(this.userId);
    const row = await this.first<{ n: number }>(`SELECT COUNT(*) AS n FROM (${sql})`, params);
    return row?.n ?? 0;
  }
}

export function snippet(text: string, term: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const match = term.replace(/\s+/g, ' ').trim();
  const at = flat.toLowerCase().indexOf(match.toLowerCase());
  if (at < 0) return flat.slice(0, 140);

  // A phone shows three lines. Start at a nearby sentence or the matching
  // word so a preceding part number cannot push the match out of view.
  const prefix = flat.slice(0, at);
  const stop = Math.max(prefix.lastIndexOf('. '), prefix.lastIndexOf('? '), prefix.lastIndexOf('! '));
  const sentence = stop < 0 ? 0 : stop + 2;
  const word = prefix.lastIndexOf(' ') + 1;
  const start = at - sentence <= 18 ? sentence : at - word <= 18 ? word : at;
  const end = at + match.length + 70;
  return `${start > sentence ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

/**
 * Use a dated saved copy if the phone cannot connect. A directory is also
 * useful during a temporary outage. Visit and report queries handle HTTP
 * errors themselves, including the server's refusal of a saved record.
 */
export async function cachedRead<T extends object>(
  fetcher: () => Promise<T>, read: () => Promise<Cached<T> | null>, save: (value: T) => Promise<void>,
  fallback: 'offline' | 'directory' = 'offline',
): Promise<Cached<T>> {
  try {
    const value: T = await fetcher();
    await save(value).catch(() => undefined);
    return value as Cached<T>;
  } catch (error) {
    if (error instanceof NetworkError || (fallback === 'directory' && error instanceof ApiError && retryableRead(error))) {
      const saved = await read();
      if (saved) {
        return saved;
      }
    }
    throw error;
  }
}
