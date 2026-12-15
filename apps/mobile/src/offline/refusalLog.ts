import type { SQLiteStorage } from 'expo-sqlite/kv-store';
import { z } from 'zod';

import { Cache, type RecordKey } from './cache';
import type { LocalStore } from './database';

type Storage = Pick<SQLiteStorage, 'getAllKeysAsync' | 'setItemSync' | 'removeItemSync'>;
const removal = z.tuple([z.string(), z.enum(['session', 'job', 'asset', 'fix-record']), z.string(), z.int().nonnegative()]);

/** A server refusal can arrive while other work has the main database
 * open in a transaction. Remember the removal synchronously in its own
 * store, before waiting in that queue. Never copy the record itself. */
export class RefusalLog {
  private readonly unwritten = new Set<string>();

  constructor(private readonly storage: Storage, readonly onFailure: () => void) {}

  remember(user: string, [kind, id]: RecordKey, startedAt: number) {
    const key = JSON.stringify([user, kind, id, startedAt]);
    try {
      this.storage.setItemSync(key, '1');
    } catch {
      // Still attempt the actual removal. If the disk refuses both writes,
      // remember it across Try again while the app is open.
      this.unwritten.add(key);
    }
    return () => this.finish(key);
  }

  private finish(key: string) {
    this.storage.removeItemSync(key);
    this.unwritten.delete(key);
  }

  async recover(store: LocalStore) {
    const pending = new Set([...await this.storage.getAllKeysAsync(), ...this.unwritten]);
    for (const key of pending) {
      const [user, kind, id, startedAt] = removal.parse(JSON.parse(key));
      // The same account and receipt checks apply after a restart.
      await new Cache(store, user).forgetVisit([kind, id], startedAt);
      this.finish(key);
    }
  }
}
