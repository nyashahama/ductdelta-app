import { migrations } from './migrations';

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
 * Serialises writes. expo-sqlite transactions are not exclusive, so without
 * this a write issued while another transaction runs would join it and could
 * be rolled back with it.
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
    return this.db.getAllAsync<T>(source, params);
  }

  first<T>(source: string, params: BindValue[] = []): Promise<T | null> {
    return this.db.getFirstAsync<T>(source, params);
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

/** Removes every tenant row so the next person on this phone starts clean. */
export async function wipeTenantData(store: LocalStore): Promise<void> {
  await store.transaction(async (db) => {
    await db.execAsync(`
      DELETE FROM local_attachments;
      DELETE FROM outbox_mutations;
      DELETE FROM cached_jobs;
      DELETE FROM cached_assets;
      DELETE FROM cached_sessions;
      DELETE FROM cached_model_pages;
      DELETE FROM cached_pages;
      DELETE FROM cached_fault_codes;
      DELETE FROM sync_meta;
    `);
  });
}
