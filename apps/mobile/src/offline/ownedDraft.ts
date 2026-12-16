import type { z } from 'zod';

import { ownsData, type LocalStore } from './database';
import { draftPrefix } from './workOwner';

/** A draft belongs to one server, person and resource. Removal compares
 * the receipt's draft so that a late response never erases a newer edit. */
export function ownedDraft<T>(schema: z.ZodType<T>, kind: string) {
  const key = (user: string, id: string) => `${draftPrefix(user)}${kind}:${id}`;
  return {
    read(store: LocalStore, user: string, id: string) {
      return store.write(async db => {
        if (!await ownsData(db, user)) return null;
        const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM sync_meta WHERE key = ?', [key(user, id)]);
        return row ? schema.parse(JSON.parse(row.value)) : null;
      });
    },
    save(store: LocalStore, user: string, id: string, draft: T) {
      return store.write(async db => {
        if (!await ownsData(db, user)) throw new Error('Account changed');
        await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [key(user, id), JSON.stringify(draft)]);
      });
    },
    remove(store: LocalStore, user: string, id: string, draft: T) {
      return store.write(async db => {
        if (!await ownsData(db, user)) throw new Error('Account changed');
        await db.runAsync('DELETE FROM sync_meta WHERE key = ? AND value = ?', [key(user, id), JSON.stringify(draft)]);
      });
    },
  };
}
