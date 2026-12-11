/**
 * Test-only adapter: runs the app's SQL against Node's built-in SQLite so the
 * migrations, outbox and sync engine are exercised against a real engine.
 */
import { DatabaseSync } from 'node:sqlite';

import type { BindValue, SqlDatabase } from './database';

export function nodeDatabase(): SqlDatabase & { close(): void } {
  const db = new DatabaseSync(':memory:');
  let depth = 0;
  return {
    async execAsync(source) {
      db.exec(source);
    },
    async runAsync(source, params: BindValue[]) {
      const result = db.prepare(source).run(...params);
      return { lastInsertRowId: Number(result.lastInsertRowid), changes: Number(result.changes) };
    },
    async getFirstAsync<T>(source: string, params: BindValue[]) {
      return (db.prepare(source).get(...params) as T | undefined) ?? null;
    },
    async getAllAsync<T>(source: string, params: BindValue[]) {
      return db.prepare(source).all(...params) as T[];
    },
    async withTransactionAsync(task) {
      if (depth > 0) {
        throw new Error('nested transaction');
      }
      depth++;
      db.exec('BEGIN');
      try {
        await task();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      } finally {
        depth--;
      }
    },
    close() {
      db.close();
    },
  };
}
