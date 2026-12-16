import { migrations } from './migrations';
import { draftPrefix, workOwner } from './workOwner';

export type BindValue = string | number | null;

/** The subset of expo-sqlite's async database the app uses. */
export interface SqlDatabase {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, params: BindValue[]): Promise<{ lastInsertRowId: number; changes: number }>;
  getFirstAsync<T>(source: string, params: BindValue[]): Promise<T | null>;
  getAllAsync<T>(source: string, params: BindValue[]): Promise<T[]>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
}

/**
 * expo-sqlite transactions are not exclusive. Queue reads and writes so
 * background sync cannot observe a partial or rolled-back transaction.
 * Inside a transaction use its db directly, never the store queue.
 */
export class LocalStore {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(readonly db: SqlDatabase) {}

  write<T>(task: (db: SqlDatabase) => Promise<T>): Promise<T> {
    const run = this.tail.then(() => task(this.db));
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** Runs `task` in one transaction. Do not call `write` from inside it. */
  transaction<T>(task: (db: SqlDatabase) => Promise<T>): Promise<T> {
    return this.write(async (db) => {
      let result: T | undefined;
      await db.withTransactionAsync(async () => {
        result = await task(db);
      });
      return result as T;
    });
  }

  all<T>(source: string, params: BindValue[] = []): Promise<T[]> {
    return this.write(db => db.getAllAsync<T>(source, params));
  }

  first<T>(source: string, params: BindValue[] = []): Promise<T | null> {
    return this.write(db => db.getFirstAsync<T>(source, params));
  }
}

/** Applies forward-only migrations, tracked in PRAGMA user_version. */
export async function migrate(db: SqlDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version', []);
  let version = row?.user_version ?? 0;
  if (version > migrations.length) {
    throw new Error(`Local database version ${version} is newer than this app (${migrations.length}).`);
  }
  while (version < migrations.length) {
    const next = version + 1;
    await db.withTransactionAsync(async () => {
      await db.execAsync(migrations[version]!);
      await db.execAsync(`PRAGMA user_version = ${next}`);
    });
    version = next;
  }
  return version;
}

export async function prepare(db: SqlDatabase): Promise<LocalStore> {
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  await migrate(db);
  return new LocalStore(db);
}

export const cacheOwnerKey = 'owner_user_id';

/** Only rows from a version before server-scoped storage can lack the
 * prefix. Upgrade both kinds of work before removing the old credentials. */
export async function bindLegacyWork(store: LocalStore, origin: string): Promise<void> {
  if (!origin) return;
  const prefix = workOwner('', origin);
  await store.transaction(async db => {
    await db.runAsync("UPDATE outbox_mutations SET user_id = ? || user_id WHERE user_id NOT GLOB '#*'", [prefix]);
    await db.runAsync(`UPDATE sync_meta SET key = 'draft:' || ? || substr(key, length('draft:') + 1)
      WHERE key GLOB 'draft:*' AND key NOT GLOB 'draft:#*'`, [prefix]);
  });
}

/** Keep the sign-in reminder after credentials are cleared, without reading
 * the contents, account names or addresses of the saved work. */
export async function hasWorkOnAnotherServer(store: LocalStore, origin: string): Promise<boolean> {
  if (!origin) return false;
  const prefix = workOwner('', origin);
  const row = await store.first<{ found: number }>(`
    SELECT EXISTS(SELECT 1 FROM outbox_mutations WHERE user_id GLOB '#*#?*' AND user_id NOT GLOB ?)
        OR EXISTS(SELECT 1 FROM sync_meta WHERE key GLOB 'draft:#*#?*' AND key NOT GLOB ?) AS found
  `, [`${prefix}*`, `draft:${prefix}*`]);
  return row?.found === 1;
}

export async function ownsData(db: SqlDatabase, userId: string | null): Promise<boolean> {
  if (!userId) return false;
  const owner = await db.getFirstAsync<{ value: string }>('SELECT value FROM sync_meta WHERE key = ?', [cacheOwnerKey]);
  return owner?.value === JSON.stringify(userId);
}

/**
 * Clear shared read caches on any change of account. Only an explicit sign-out
 * can discard the current person's drafts, pending changes and attached files.
 * Take the file list before the transaction deletes their references.
 */
export async function wipeTenantData(store: LocalStore, discardFor: string | null, origin?: string) {
  const owner = discardFor && workOwner(discardFor, origin);
  return store.transaction(async (db) => {
    const files = await db.getAllAsync<{ local_uri: string }>(
      'SELECT local_uri FROM local_attachments JOIN outbox_mutations ON mutation_id = id WHERE user_id = ?', [owner],
    );
    await db.runAsync('DELETE FROM outbox_mutations WHERE user_id = ?', [owner]);
    const pages = await db.getAllAsync<{ local_image_uri: string }>('SELECT local_image_uri FROM cached_pages WHERE local_image_uri IS NOT NULL', []);
    await db.execAsync(`
      DELETE FROM cached_jobs;
      DELETE FROM cached_assets;
      DELETE FROM cached_sessions;
      DELETE FROM cached_model_pages;
      DELETE FROM cached_pages;
      DELETE FROM cached_fault_codes;
      DELETE FROM sync_meta WHERE key NOT GLOB 'draft:*';
    `);
    if (discardFor) await db.runAsync('DELETE FROM sync_meta WHERE key GLOB ?', [`${draftPrefix(discardFor, origin)}*`]);
    return { files: files.map((f) => f.local_uri), pages: pages.map((p) => p.local_image_uri) };
  });
}
