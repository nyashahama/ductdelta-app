import { z } from 'zod';

import { Cache, type RemovalKey } from './cache';
import type { LocalStore } from './database';

type RemovalStore = {
  getAllKeysAsync(): Promise<string[]>;
  setItemSync(key: string, value: string): void;
  removeItemSync(key: string): void;
};

export type ListOrPage = readonly ['workday', 'me' | 'anyone'] | readonly ['page', string];
const removal = z.union([
  z.tuple([z.string(), z.enum(['session', 'job', 'asset', 'fix-record', 'page', 'replies']), z.string(), z.int().nonnegative()]),
  z.tuple([z.string(), z.literal('workday'), z.enum(['me', 'anyone']), z.int().nonnegative()]),
]);

/** A server refusal can arrive while other work has the main database
 * open in a transaction. Remember the removal synchronously in its own
 * store, before waiting in that queue. Never copy the record itself. */
export class RefusalLog {
  private readonly unwritten = new Set<string>();

  constructor(private readonly storage: RemovalStore, readonly onFailure: () => void) {}

  remember(user: string, [kind, id]: RemovalKey | ListOrPage, startedAt: number) {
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
    const images: string[] = [];
    const pending = new Set([...await this.storage.getAllKeysAsync(), ...this.unwritten]);
    for (const key of pending) {
      const [user, kind, id, startedAt] = removal.parse(JSON.parse(key));
      // The same account and receipt checks apply after a restart.
      const cache = new Cache(store, user);
      if (kind === 'workday') await cache.forgetJobPages(id);
      else if (kind === 'page') images.push(...await cache.forgetPage(id));
      else await cache.forgetVisit([kind, id], startedAt);
      this.finish(key);
    }
    return images;
  }
}
